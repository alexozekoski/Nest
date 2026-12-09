/**
 * Helper that runs an administrator console for Nest on Windows (see elevated.ts).
 *
 * Started elevated, with Nest's executable in Node mode:
 *   <Nest> elevatedHost.js <pipe> <token> [pty module]
 * It connects to Nest's pipe, says hello with the token, then waits for
 * `{ "t": "start", "shell": "cmd" | "powershell", cols, rows, cwd }`. Afterwards:
 *  - from Nest: `{ t: "in", d }`, `{ t: "resize", cols, rows }`, `{ t: "kill" }`;
 *  - to Nest: `{ t: "out", d }`, `{ t: "exit", code }`, `{ t: "error", error }`.
 * The helper exits when the console ends or the pipe closes. It only starts Command Prompt or
 * PowerShell from the Windows folder, whatever the pipe asks.
 */
import net from 'node:net';
import path from 'node:path';

interface Pty {
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

const [pipe, token, ptyModule = '@lydell/node-pty'] = process.argv.slice(2);

function shellFile(shell: unknown): { file: string; args: string[] } | null {
  const windows = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  if (process.platform !== 'win32') return shell === 'cmd' || shell === 'powershell' ? { file: '/bin/sh', args: [] } : null; // tests only
  if (shell === 'cmd') return { file: path.win32.join(windows, 'System32', 'cmd.exe'), args: [] };
  if (shell === 'powershell') return { file: path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] };
  return null;
}

const size = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1000, Math.max(2, Math.round(value))) : fallback;

function main(): void {
  if (!pipe || !token) {
    process.exitCode = 2;
    return;
  }
  const socket = net.connect(pipe);
  let pty: Pty | null = null;
  const send = (message: Record<string, unknown>) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };
  const quit = () => {
    try {
      pty?.kill();
    } catch {
      /* already gone */
    }
    socket.end();
    setTimeout(() => process.exit(0), 200);
  };

  socket.setEncoding('utf8');
  socket.on('connect', () => send({ t: 'hello', token }));
  socket.on('error', () => process.exit(1));
  socket.on('close', quit);

  let buffer = '';
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.t === 'start' && !pty) {
        const command = shellFile(message.shell);
        if (!command) {
          send({ t: 'error', error: 'Unknown console.' });
          send({ t: 'exit', code: 1 });
          quit();
          return;
        }
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { spawn } = require(ptyModule) as { spawn: (file: string, args: string[], options: object) => Pty };
          const env: Record<string, string> = {};
          for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^ELECTRON_/i.test(key)) env[key] = value;
          pty = spawn(command.file, command.args, {
            name: 'xterm-256color',
            cols: size(message.cols, 80),
            rows: size(message.rows, 24),
            cwd: typeof message.cwd === 'string' && message.cwd ? message.cwd : process.cwd(),
            env,
          });
        } catch (error) {
          send({ t: 'error', error: `Could not start the console: ${(error as Error).message}` });
          send({ t: 'exit', code: 1 });
          quit();
          return;
        }
        pty.onData((d) => send({ t: 'out', d }));
        pty.onExit(({ exitCode }) => {
          send({ t: 'exit', code: exitCode });
          pty = null;
          quit();
        });
      } else if (message.t === 'in' && typeof message.d === 'string') {
        pty?.write(message.d);
      } else if (message.t === 'resize') {
        try {
          pty?.resize(size(message.cols, 80), size(message.rows, 24));
        } catch {
          /* exiting */
        }
      } else if (message.t === 'kill') {
        quit();
      }
    }
  });
}

main();
