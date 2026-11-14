import { StringDecoder } from 'node:string_decoder';
import type { Client, ClientChannel, ClientError, ConnectConfig } from 'ssh2';
import type { AppEvent, SshKeyInfo, SshServerConfig, SshSessionInfo, TerminalSize } from '../../src/shared/types';
import { normalizeKey, normalizeServer } from '../storage/SshServerRepository';
import { fingerprintOf, keyTypeOf } from './KnownHosts';
import type { KnownHosts } from './KnownHosts';

export type Ssh2Module = typeof import('ssh2');

/** Loads the `ssh2` package on first use, so the rest of the app works even if it is missing. */
export function loadSsh2(): Ssh2Module {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('ssh2') as Ssh2Module;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') {
      throw new Error('SSH support needs the "ssh2" package, which is not installed. Run "npm install" in the Nest folder and restart the app.');
    }
    throw error;
  }
}

interface HostKey {
  fingerprint: string;
  keyType: string;
  isNew: boolean;
}

interface Session {
  id: string;
  serverId: string;
  client?: Client;
  channel?: ClientChannel;
  /** Set by `disconnect`, also while still connecting. */
  closed: boolean;
  pending: string;
  flushScheduled: boolean;
}

const CONNECT_TIMEOUT_MS = 20_000;

/**
 * Opens and drives interactive SSH shell sessions (one per terminal tab).
 *
 * Output is pushed to the renderer as `ssh-data` events, batched per event-loop turn, and the
 * end of a session as `ssh-closed`. The renderer chooses the session id, so output that arrives
 * before `connect` resolves (e.g. the login banner) is never lost.
 */
export class SshManager {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly servers: { get(id: string): SshServerConfig | undefined },
    private readonly knownHosts: KnownHosts,
    private readonly emit: (event: AppEvent) => void,
    private readonly load: () => Ssh2Module = loadSsh2,
  ) {}

  /** Validates a private key (and its passphrase) and describes it. */
  checkKey(privateKey: string | undefined, passphrase?: string): SshKeyInfo {
    const key = normalizeKey(privateKey);
    if (!key) throw new Error('Paste a private key or load it from a file.');
    if (/^(ssh-|ecdsa-|sk-)[\w@.-]+ AAAA/.test(key)) {
      throw new Error('This is a public key. Use the private key instead (the file without ".pub", e.g. id_ed25519).');
    }
    const parsed = this.load().utils.parseKey(key, passphrase || undefined);
    if (parsed instanceof Error) throw new Error(describeKeyError(parsed.message));
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!first) throw new Error('No private key found in this text.');
    return { type: first.type, comment: first.comment || '' };
  }

  /** Connects and authenticates with a throw-away session. A new host key is not saved. */
  async test(input: SshServerConfig): Promise<string> {
    const server = normalizeServer(input);
    const { client, hostKey } = await this.open(server, false);
    client.end();
    const known = hostKey.isNew ? ' (not seen before)' : '';
    return `Logged in to ${server.host}:${server.port} as ${server.username}. Host key ${hostKey.keyType} ${hostKey.fingerprint}${known}.`;
  }

  /** Connects a saved server and opens an interactive shell with a pseudo-terminal. */
  async connect(serverId: string, sessionId: string, size: TerminalSize): Promise<SshSessionInfo> {
    if (!sessionId || this.sessions.has(sessionId)) throw new Error('Invalid or duplicate session id.');
    const server = this.servers.get(serverId);
    if (!server) throw new Error('This SSH server no longer exists.');

    const session: Session = { id: sessionId, serverId, closed: false, pending: '', flushScheduled: false };
    this.sessions.set(sessionId, session);
    try {
      const { client, hostKey } = await this.open(
        server,
        true,
        (created) => (session.client = created),
        (banner) => this.output(session, banner.replace(/\r?\n/g, '\r\n')),
      );
      // Attached before anything asynchronous happens, so no error can go unhandled.
      client.on('error', (error) => this.finish(sessionId, describeError(error, server)));
      client.on('close', () => this.finish(sessionId));
      if (session.closed) throw new Error('Connection cancelled.');

      const { cols, rows } = clampSize(size);
      const channel = await new Promise<ClientChannel>((resolve, reject) => {
        client.shell({ term: 'xterm-256color', cols, rows, width: 0, height: 0 }, (error, stream) =>
          error ? reject(error) : resolve(stream),
        );
      });
      session.channel = channel;

      const stdout = new StringDecoder('utf8');
      const stderr = new StringDecoder('utf8');
      channel.on('data', (chunk: Buffer) => this.output(session, stdout.write(chunk)));
      channel.stderr.on('data', (chunk: Buffer) => this.output(session, stderr.write(chunk)));
      channel.on('close', () => client.end());
      if (session.closed) client.end();

      return { sessionId, serverId, fingerprint: hostKey.fingerprint, keyType: hostKey.keyType, newHostKey: hostKey.isNew };
    } catch (error) {
      // Quietly: the caller gets the error, so no `ssh-closed` event is needed.
      this.sessions.delete(sessionId);
      session.client?.end();
      throw error;
    }
  }

  /** Sends keystrokes / pasted text to the shell. Ignored once the session has ended. */
  write(sessionId: string, data: string): void {
    const channel = this.sessions.get(sessionId)?.channel;
    if (channel?.writable) channel.write(data);
  }

  resize(sessionId: string, size: TerminalSize): void {
    const { cols, rows } = clampSize(size);
    this.sessions.get(sessionId)?.channel?.setWindow(rows, cols, 0, 0);
  }

  disconnect(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.closed = true;
    if (session.client) session.client.end();
  }

  /** Closes every session of a server (e.g. before deleting it). */
  disconnectServer(serverId: string): void {
    for (const session of [...this.sessions.values()]) if (session.serverId === serverId) this.disconnect(session.id);
  }

  disconnectAll(): void {
    for (const id of [...this.sessions.keys()]) this.disconnect(id);
  }

  /** Forgets the saved host key of a server, so the next connection accepts the new one. */
  forgetHostKey(server: Pick<SshServerConfig, 'host' | 'port'>): boolean {
    return this.knownHosts.remove(server.host.trim(), Number(server.port) || 22);
  }

  /** Number of open sessions (for tests and diagnostics). */
  get size(): number {
    return this.sessions.size;
  }

  /* -------------------------------------------------------------------------- */

  private open(
    server: SshServerConfig,
    saveNewHostKey: boolean,
    onClient?: (client: Client) => void,
    onBanner?: (message: string) => void,
  ): Promise<{ client: Client; hostKey: HostKey }> {
    if (!server.host) return Promise.reject(new Error('Enter the server host.'));
    if (!server.username) return Promise.reject(new Error('Enter the user name.'));
    if (server.auth === 'key') this.checkKey(server.privateKey, server.passphrase);

    const { Client: SshClient } = this.load();
    const client = new SshClient();
    onClient?.(client);
    const known = this.knownHosts.get(server.host, server.port);
    let seen: { fingerprint: string; keyType: string } | undefined;
    let mismatch = false;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        client.end();
        reject(new Error(message));
      };
      const onError = (error: ClientError) =>
        fail(mismatch && seen && known ? hostKeyChangedMessage(server, known.fingerprint, seen.fingerprint) : describeError(error, server));
      client.once('error', onError);
      // Closed without an error, e.g. disconnected by the user while still connecting.
      client.once('close', () => fail(`The connection to ${server.host}:${server.port} was closed before logging in.`));
      client.once('ready', () => {
        if (settled) return;
        settled = true;
        client.removeListener('error', onError);
        client.setNoDelay(true); // the socket is connected now: make sure the option is applied
        const hostKey: HostKey = { fingerprint: seen?.fingerprint ?? '', keyType: seen?.keyType ?? '', isNew: !known };
        if (hostKey.isNew && saveNewHostKey && seen) this.knownHosts.add(server.host, server.port, seen.fingerprint, seen.keyType);
        resolve({ client, hostKey });
      });
      if (onBanner) client.on('banner', onBanner);
      // Password logins are often served as keyboard-interactive: answer each prompt with the password.
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) =>
        finish(prompts.map(() => (server.auth === 'password' ? (server.password ?? '') : ''))),
      );

      const config: ConnectConfig = {
        host: server.host,
        port: server.port,
        username: server.username,
        readyTimeout: CONNECT_TIMEOUT_MS,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        hostVerifier: (key) => {
          seen = { fingerprint: fingerprintOf(key), keyType: keyTypeOf(key) };
          if (known && known.fingerprint !== seen.fingerprint) {
            mismatch = true;
            return false;
          }
          return true;
        },
      };
      if (server.auth === 'key') {
        config.privateKey = normalizeKey(server.privateKey);
        if (server.passphrase) config.passphrase = server.passphrase;
      } else {
        config.password = server.password ?? '';
        config.tryKeyboard = true;
      }

      try {
        client.connect(config);
        // ssh2 leaves Nagle's algorithm on. For an interactive terminal every keystroke is a tiny
        // packet that Nagle (with the server's delayed ACKs) can hold back for tens of milliseconds,
        // which is felt as lag on arrows and typing. OpenSSH disables it too (TCP_NODELAY).
        client.setNoDelay(true);
      } catch (error) {
        fail(describeError(error as ClientError, server));
      }
    });
  }

  private output(session: Session, text: string): void {
    if (!text) return;
    session.pending += text;
    if (session.flushScheduled) return;
    session.flushScheduled = true;
    setImmediate(() => this.flush(session));
  }

  private flush(session: Session): void {
    session.flushScheduled = false;
    if (!session.pending) return;
    const data = session.pending;
    session.pending = '';
    this.emit({ type: 'ssh-data', sessionId: session.id, data });
  }

  private finish(sessionId: string, reason?: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.flush(session);
    this.sessions.delete(sessionId);
    this.emit(session.closed || !reason ? { type: 'ssh-closed', sessionId } : { type: 'ssh-closed', sessionId, reason });
  }
}

function clampSize(size: TerminalSize | undefined): TerminalSize {
  const clamp = (value: unknown, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(value)) || fallback));
  return { cols: clamp(size?.cols, 80, 1000), rows: clamp(size?.rows, 24, 500) };
}

/** Human-friendly message for connection and authentication errors. */
export function describeError(error: ClientError | Error, server: Pick<SshServerConfig, 'host' | 'port' | 'username' | 'auth'>): string {
  const { level, code } = error as ClientError;
  const where = `${server.host}:${server.port}`;
  if (level === 'client-authentication') {
    return `Authentication failed for ${server.username}@${server.host}: the server rejected the ${server.auth === 'key' ? 'private key' : 'password'}.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Host "${server.host}" was not found. Check the address.`;
  if (code === 'ECONNREFUSED') return `Connection refused by ${where}. Is the SSH server running, and is the port right?`;
  if (code === 'ETIMEDOUT' || level === 'client-timeout' || /timed out/i.test(error.message)) {
    return `Timed out connecting to ${where}. Check the address, the port and any firewall or VPN.`;
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `${where} is unreachable from this network.`;
  if (code === 'ECONNRESET') return `The connection to ${where} was reset.`;
  if (/passphrase/i.test(error.message)) return describeKeyError(error.message);
  return error.message || String(error);
}

function describeKeyError(message: string): string {
  if (/no passphrase given|encrypted/i.test(message) && /passphrase/i.test(message)) {
    return 'This private key is protected by a passphrase: enter it in the Passphrase field.';
  }
  if (/bad passphrase|decrypt|integrity check/i.test(message)) return 'Wrong passphrase for this private key.';
  if (/unsupported key format|cannot parse|unknown/i.test(message)) {
    return `Unrecognized private key (${message}). Use an OpenSSH, PEM or PuTTY (.ppk) private key.`;
  }
  return `Invalid private key: ${message}`;
}

function hostKeyChangedMessage(server: Pick<SshServerConfig, 'host' | 'port'>, saved: string, received: string): string {
  return (
    `The host key of ${server.host}:${server.port} has changed, so the connection was refused.\n` +
    `Saved key:    ${saved}\nReceived key: ${received}\n` +
    'Someone could be intercepting the connection, or the server was reinstalled. If you trust the change, ' +
    'use "Forget host key" in the server settings and connect again.'
  );
}
