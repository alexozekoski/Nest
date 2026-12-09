import os from 'node:os';
import path from 'node:path';
import { localId, parseLocalId, profileName, shellsFor } from '../../src/shared/localTerminal';
import type { LocalProfile, LocalShell } from '../../src/shared/localTerminal';
import type { AppEvent, SshSessionInfo, TerminalSize } from '../../src/shared/types';

/** What Nest needs from a pseudo-terminal (the shape of node-pty's IPty). */
export interface PtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface PtyOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

/** Starts a program in a pseudo-terminal (node-pty's `spawn`). */
export type PtySpawner = (file: string, args: string[], options: PtyOptions) => PtyProcess;

/** Starts an administrator console on Windows (see elevated.ts). */
export type ElevatedSpawner = (shell: LocalShell, size: TerminalSize, cwd: string) => Promise<PtyProcess>;

export interface LocalTerminalOptions {
  platform?: NodeJS.Platform;
  spawn?: PtySpawner;
  elevate?: ElevatedSpawner;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

/** Package with prebuilt node-pty binaries for Windows, macOS and Linux (no compiler needed). */
export const PTY_MODULE = '@lydell/node-pty';

/** node-pty, loaded when the first local terminal opens. */
export function loadPtySpawner(moduleName = PTY_MODULE): PtySpawner {
  let pty: { spawn: PtySpawner };
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    pty = require(moduleName) as { spawn: PtySpawner };
  } catch (error) {
    throw new Error(`Local terminals need the ${moduleName} package. Run "npm install" in the project and restart Nest. (${(error as Error).message})`);
  }
  return (file, args, options) => pty.spawn(file, args, options);
}

/** Environment for a local shell: the app's own, without Electron's variables. */
export function shellEnv(env: NodeJS.ProcessEnv, platform: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || /^ELECTRON_|^VUE_DEV_SERVER_URL$|^NEST_PIPE$/i.test(key)) continue;
    result[key] = value;
  }
  if (platform !== 'win32') {
    result.TERM = 'xterm-256color';
    result.COLORTERM = 'truecolor';
  }
  return result;
}

/** Program and arguments of a shell (not as administrator; see the manager for that). */
export function shellCommand(shell: LocalShell, platform: string, env: NodeJS.ProcessEnv): { file: string; args: string[] } {
  if (shell === 'cmd') return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: [] };
  if (shell === 'powershell') {
    const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
    return { file: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] };
  }
  const fallback = platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return { file: env.SHELL || fallback, args: ['-l'] };
}

interface LocalSession {
  id: string;
  pty: PtyProcess;
  closing: boolean;
}

/**
 * Runs the local terminals: a shell per tab in a real pseudo-terminal (ConPTY on Windows), so
 * line editing, colors and full-screen programs work as in a normal console.
 *
 * Output and the end of a session are sent as the same `ssh-data` / `ssh-closed` events as SSH
 * sessions, so the terminal tabs handle both alike.
 *
 * As administrator:
 *  - Windows: a small helper is started elevated (Windows asks for permission) and relays the
 *    console to Nest (elevated.ts);
 *  - macOS / Linux: the shell is `sudo -i`, which asks for the password in the terminal.
 */
export class LocalTerminalManager {
  private readonly sessions = new Map<string, LocalSession>();
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private spawner: PtySpawner | undefined;

  constructor(
    private readonly emit: (event: AppEvent) => void,
    private readonly options: LocalTerminalOptions = {},
  ) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? os.homedir();
    this.spawner = options.spawn;
  }

  /** Shells offered on this computer, each also as administrator. */
  profiles(): LocalProfile[] {
    const list: LocalProfile[] = [];
    for (const shell of shellsFor(this.platform)) {
      for (const admin of [false, true]) {
        const { file, args } = shellCommand(shell, this.platform, this.env);
        const command = admin && this.platform !== 'win32' ? 'sudo -i' : [(this.platform === 'win32' ? path.win32 : path.posix).basename(file), ...args].join(' ');
        list.push({ id: localId(shell, admin), shell, admin, name: profileName(shell, admin), command });
      }
    }
    return list;
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  get count(): number {
    return this.sessions.size;
  }

  async open(profileId: string, sessionId: string, size: TerminalSize): Promise<SshSessionInfo> {
    const parsed = parseLocalId(profileId);
    if (!parsed || !shellsFor(this.platform).includes(parsed.shell)) throw new Error(`"${profileId}" is not a terminal available on this computer.`);
    if (this.sessions.has(sessionId)) throw new Error('This terminal is already open.');
    const cols = clampSize(size.cols, 80);
    const rows = clampSize(size.rows, 24);

    let pty: PtyProcess;
    if (parsed.admin && this.platform === 'win32') {
      if (!this.options.elevate) throw new Error('Administrator consoles are not available.');
      pty = await this.options.elevate(parsed.shell, { cols, rows }, this.homeDir);
    } else {
      const { file, args } = parsed.admin ? { file: 'sudo', args: ['-i'] } : shellCommand(parsed.shell, this.platform, this.env);
      this.spawner ??= loadPtySpawner();
      try {
        pty = this.spawner(file, args, { name: 'xterm-256color', cols, rows, cwd: this.homeDir, env: shellEnv(this.env, this.platform) });
      } catch (error) {
        throw new Error(`Could not start ${file}: ${(error as Error).message}`);
      }
    }

    const session: LocalSession = { id: sessionId, pty, closing: false };
    this.sessions.set(sessionId, session);
    pty.onData((data) => {
      if (this.sessions.get(sessionId) === session) this.emit({ type: 'ssh-data', sessionId, data });
    });
    pty.onExit(({ exitCode }) => {
      if (this.sessions.get(sessionId) !== session) return;
      this.sessions.delete(sessionId);
      const reason = session.closing || exitCode === 0 ? undefined : `The console ended with exit code ${exitCode}.`;
      this.emit(reason ? { type: 'ssh-closed', sessionId, reason } : { type: 'ssh-closed', sessionId });
    });
    return { sessionId, serverId: profileId, fingerprint: '', keyType: '', newHostKey: false };
  }

  write(sessionId: string, data: string): void {
    this.sessions.get(sessionId)?.pty.write(data);
  }

  resize(sessionId: string, size: TerminalSize): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    try {
      session.pty.resize(clampSize(size.cols, 80), clampSize(size.rows, 24));
    } catch {
      /* the console may have just exited */
    }
  }

  close(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.closing = true;
    this.sessions.delete(sessionId);
    try {
      session.pty.kill();
    } catch {
      /* already gone */
    }
    this.emit({ type: 'ssh-closed', sessionId });
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
  }
}

function clampSize(value: unknown, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(1000, Math.max(2, number));
}
