import { createHash } from 'node:crypto';
import { JsonFileStore } from '../storage/JsonFileStore';
import type { StoreCipher } from '../storage/StoreCipher';

export interface KnownHost {
  fingerprint: string;
  keyType: string;
  addedAt: string;
}

interface KnownHostsFile {
  version: 1;
  /** Keyed by `host:port` (host lower-cased). */
  hosts: Record<string, KnownHost>;
}

/**
 * Host keys of the SSH servers Nest has connected to, in `<userData>/ssh-known-hosts.json`.
 *
 * Works like OpenSSH with `StrictHostKeyChecking=accept-new`: the key of a new server is saved
 * on the first connection, and a later connection whose key differs is refused (it could be a
 * man-in-the-middle attack, or the server was reinstalled; the user can then forget the key).
 */
export class KnownHosts {
  private readonly store: JsonFileStore<KnownHostsFile>;

  constructor(filePath: string, cipher?: StoreCipher) {
    this.store = new JsonFileStore<KnownHostsFile>(filePath, () => ({ version: 1, hosts: {} }), cipher);
  }

  get(host: string, port: number): KnownHost | undefined {
    return this.store.read().hosts?.[hostKey(host, port)];
  }

  add(host: string, port: number, fingerprint: string, keyType: string): void {
    const file = this.store.read();
    const hosts = { ...(file.hosts ?? {}), [hostKey(host, port)]: { fingerprint, keyType, addedAt: new Date().toISOString() } };
    this.store.write({ version: 1, hosts });
  }

  /** Forgets the saved key. Returns `true` if there was one. */
  remove(host: string, port: number): boolean {
    const file = this.store.read();
    const key = hostKey(host, port);
    if (!file.hosts?.[key]) return false;
    const hosts = { ...file.hosts };
    delete hosts[key];
    this.store.write({ version: 1, hosts });
    return true;
  }

  encryptAtRest(): boolean {
    return this.store.encryptIfPlain();
  }
}

function hostKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

/** OpenSSH-style fingerprint of a host key in SSH wire format: `SHA256:<base64, no padding>`. */
export function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** Algorithm name at the start of a wire-format key, e.g. `ssh-ed25519`. */
export function keyTypeOf(key: Buffer): string {
  if (key.length < 4) return 'unknown';
  const length = key.readUInt32BE(0);
  return length > 0 && length < 64 && key.length >= 4 + length ? key.subarray(4, 4 + length).toString('latin1') : 'unknown';
}
