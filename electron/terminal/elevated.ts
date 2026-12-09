import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { LocalShell } from '../../src/shared/localTerminal';
import type { TerminalSize } from '../../src/shared/types';
import type { PtyProcess } from './LocalTerminalManager';

/**
 * Administrator consoles on Windows.
 *
 * Nest itself runs without administrator rights, and Windows cannot attach an elevated console to
 * a process that is not elevated. So Nest:
 *  1. listens on a new, randomly named pipe;
 *  2. starts `elevatedHost.js` (with Nest's own executable in Node mode) through
 *     `Start-Process -Verb RunAs`, which shows the Windows permission prompt (UAC);
 *  3. the helper connects back to the pipe with a one-time token, starts the console in a
 *     pseudo-terminal, and relays its input and output.
 *
 * The helper only starts Command Prompt or PowerShell, never a program named by the pipe.
 * Messages are one JSON object per line (see elevatedHost.ts).
 */

/** How long the user has to answer the Windows prompt. */
const CONNECT_TIMEOUT_MS = 120_000;

export interface ElevatedOptions {
  /** Executable that runs the helper in Node mode (Nest's own: `process.execPath`). */
  execPath: string;
  /** Compiled elevatedHost.js. */
  helperPath: string;
  /** Starts the helper elevated. Default: UAC through PowerShell. Tests start it directly. */
  launch?: (command: ElevatedCommand) => Promise<void>;
  /** Module the helper loads node-pty from (tests pass a fake). */
  ptyModule?: string;
  connectTimeoutMs?: number;
}

export interface ElevatedCommand {
  execPath: string;
  helperPath: string;
  args: string[];
}

/** Starts `command` elevated on Windows: the user sees the Windows permission prompt. */
export function launchWithUac(command: ElevatedCommand): Promise<void> {
  const quoted = (value: string) => `"${value}"`;
  const cmdLine = `/d /c set ELECTRON_RUN_AS_NODE=1&& ${[quoted(command.execPath), quoted(command.helperPath), ...command.args.map(quoted)].join(' ')}`;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `Start-Process -FilePath $env:ComSpec -ArgumentList '${cmdLine.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden`,
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: CONNECT_TIMEOUT_MS },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        const text = `${stderr || error.message}`;
        reject(new Error(/cancel/i.test(text) ? 'Windows did not get permission: the administrator console was cancelled.' : `Could not start the administrator console: ${text.trim().split(/\r?\n/)[0]}`));
      },
    );
  });
}

/** Starts an administrator console and returns it as a pseudo-terminal of this process. */
export async function spawnElevated(shell: LocalShell, size: TerminalSize, cwd: string, options: ElevatedOptions): Promise<PtyProcess> {
  const token = randomBytes(24).toString('hex');
  const pipe = process.platform === 'win32'
    ? `\\\\.\\pipe\\nest-elevated-${randomBytes(12).toString('hex')}`
    : path.join(os.tmpdir(), `nest-elevated-${randomBytes(8).toString('hex')}.sock`);
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => resolve());
  });

  const timeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  let socket: net.Socket;
  const wait = waitForHelper(server, token, timeoutMs);
  try {
    const args = [pipe, token, ...(options.ptyModule ? [options.ptyModule] : [])];
    await (options.launch ?? launchWithUac)({ execPath: options.execPath, helperPath: options.helperPath, args });
    socket = await wait.connected;
  } catch (error) {
    wait.cancel();
    throw error;
  } finally {
    server.close(); // only one helper may connect
  }

  const pty = new RemotePty(socket);
  pty.send({ t: 'start', shell, cols: size.cols, rows: size.rows, cwd });
  return pty;
}

function waitForHelper(server: net.Server, token: string, timeoutMs: number): { connected: Promise<net.Socket>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const cancel = () => {
    clearTimeout(timer);
    server.removeAllListeners('connection');
  };
  const connected = new Promise<net.Socket>((resolve, reject) => {
    timer = setTimeout(() => {
      server.removeAllListeners('connection');
      reject(new Error('The administrator console did not start (no answer to the Windows prompt).'));
    }, timeoutMs);
    server.on('connection', (socket: net.Socket) => {
      socket.setEncoding('utf8');
      let buffer = '';
      const onData = (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline < 0) {
          if (buffer.length > 4096) socket.destroy();
          return;
        }
        socket.off('data', onData);
        let hello: { t?: string; token?: string } = {};
        try {
          hello = JSON.parse(buffer.slice(0, newline));
        } catch {
          /* refused below */
        }
        if (hello.t !== 'hello' || hello.token !== token) {
          socket.destroy();
          return;
        }
        clearTimeout(timer);
        server.removeAllListeners('connection');
        const rest = buffer.slice(newline + 1);
        if (rest) setImmediate(() => socket.emit('data', rest));
        resolve(socket);
      };
      socket.on('data', onData);
      socket.on('error', () => socket.destroy());
    });
  });
  connected.catch(() => undefined); // awaited by the caller, unless the launch failed first
  return { connected, cancel };
}

/** The elevated console, seen through the pipe. */
class RemotePty implements PtyProcess {
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: { exitCode: number }) => void>();
  private exited = false;

  constructor(private readonly socket: net.Socket) {
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message: { t?: string; d?: string; code?: number; error?: string };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.t === 'out' && typeof message.d === 'string') for (const listener of this.dataListeners) listener(message.d);
        else if (message.t === 'error' && message.error) for (const listener of this.dataListeners) listener(`\r\n${message.error}\r\n`);
        else if (message.t === 'exit') this.finish(typeof message.code === 'number' ? message.code : 0);
      }
    });
    socket.on('close', () => this.finish(0));
    socket.on('error', () => undefined);
  }

  send(message: Record<string, unknown>): void {
    if (!this.socket.destroyed) this.socket.write(`${JSON.stringify(message)}\n`);
  }

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener);
    return { dispose: () => this.dataListeners.delete(listener) };
  }

  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.add(listener);
    return { dispose: () => this.exitListeners.delete(listener) };
  }

  write(data: string): void {
    this.send({ t: 'in', d: data });
  }

  resize(cols: number, rows: number): void {
    this.send({ t: 'resize', cols, rows });
  }

  kill(): void {
    this.send({ t: 'kill' });
    this.socket.end();
  }

  private finish(exitCode: number): void {
    if (this.exited) return;
    this.exited = true;
    for (const listener of this.exitListeners) listener({ exitCode });
    this.socket.destroy();
  }
}
