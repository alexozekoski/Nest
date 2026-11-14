import { randomUUID } from 'node:crypto';
import type { SshServerConfig } from '../../src/shared/types';
import { sanitizeThumbnail } from './images';
import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

interface SshServersFile {
  version: 1;
  servers: SshServerConfig[];
}

/** Longest private key accepted (the largest RSA keys are around 12 KB). */
export const MAX_PRIVATE_KEY_LENGTH = 64 * 1024;

/**
 * Persists saved SSH servers in `<userData>/ssh-servers.json`.
 *
 * The whole file is encrypted with the operating system keychain (see {@link StoreCipher}):
 * passwords, private keys and passphrases are never written in clear text.
 */
export class SshServerRepository {
  private readonly store: JsonFileStore<SshServersFile>;

  constructor(filePath: string, cipher?: StoreCipher) {
    this.store = new JsonFileStore<SshServersFile>(filePath, () => ({ version: 1, servers: [] }), cipher);
  }

  list(): SshServerConfig[] {
    return this.store.read().servers ?? [];
  }

  get(id: string): SshServerConfig | undefined {
    return this.list().find((s) => s.id === id);
  }

  /** Creates or updates a server and returns the saved version. */
  save(server: SshServerConfig): SshServerConfig {
    return this.saveAll([server])[0];
  }

  /** Creates or updates several servers (matched by id) with a single write. Validates them all first. */
  saveAll(list: SshServerConfig[]): SshServerConfig[] {
    const normalized = list.map((server) => normalizeServer(server));
    const servers = this.list();
    const savedList = normalized.map((saved) => {
      const index = servers.findIndex((s) => s.id === saved.id);
      if (index < 0) {
        servers.push(saved);
        return saved;
      }
      servers[index] = { ...saved, createdAt: servers[index].createdAt || saved.createdAt };
      return servers[index];
    });
    this.store.write({ version: 1, servers });
    return savedList;
  }

  delete(id: string): void {
    this.store.write({ version: 1, servers: this.list().filter((s) => s.id !== id) });
  }

  /** Encrypts a file written without encryption. Returns `true` when it was rewritten. */
  encryptAtRest(): boolean {
    return this.store.encryptIfPlain();
  }
}

/** Cleans up a server before it is saved: trims text, drops the credentials of the unused method. */
export function normalizeServer(server: SshServerConfig): SshServerConfig {
  const now = new Date().toISOString();
  const host = String(server.host ?? '').trim();
  const username = String(server.username ?? '').trim();
  const port = Number(server.port) || 22;
  if (port < 1 || port > 65535) throw new Error('Port must be 1–65535.');
  const auth = server.auth === 'key' ? 'key' : 'password';
  const privateKey = auth === 'key' ? normalizeKey(server.privateKey) : undefined;
  if (privateKey && privateKey.length > MAX_PRIVATE_KEY_LENGTH) throw new Error('The private key is too large.');

  return {
    id: server.id || randomUUID(),
    name: String(server.name ?? '').trim() || (host ? `${username ? `${username}@` : ''}${host}` : 'Untitled server'),
    host,
    port,
    username,
    auth,
    password: auth === 'password' ? server.password || undefined : undefined,
    privateKey,
    privateKeyFile: auth === 'key' && privateKey ? server.privateKeyFile || undefined : undefined,
    passphrase: auth === 'key' ? server.passphrase || undefined : undefined,
    color: server.color,
    logo: sanitizeThumbnail(server.logo),
    createdAt: server.createdAt || now,
    updatedAt: now,
  };
}

/** Normalizes line endings and surrounding blank space of a pasted key. */
export function normalizeKey(key: string | undefined): string | undefined {
  const text = String(key ?? '').replace(/\r\n?/g, '\n').trim();
  return text ? `${text}\n` : undefined;
}
