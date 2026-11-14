import { randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import type { ConnectionConfig } from '../../src/shared/types';
import { sanitizeThumbnail } from './images';
import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

/** A connection as found in the file. Older versions encrypted only the password field. */
interface StoredConnection extends Omit<ConnectionConfig, 'password'> {
  password?: string;
  /** Legacy: `true` when `password` holds base64 data encrypted with Electron safeStorage. */
  passwordEncrypted?: boolean;
}

interface ConnectionsFile {
  version: 1;
  connections: StoredConnection[];
}

/**
 * Persists saved database connections in `<userData>/connections.json`.
 *
 * The whole file is encrypted with the operating system keychain (see {@link StoreCipher}),
 * so host names, user names and passwords are never stored in clear text. When no keychain
 * is available (some Linux setups) the file is stored as plain JSON.
 */
export class ConnectionRepository {
  private readonly store: JsonFileStore<ConnectionsFile>;

  constructor(filePath: string, cipher?: StoreCipher) {
    this.store = new JsonFileStore<ConnectionsFile>(filePath, () => ({ version: 1, connections: [] }), cipher);
  }

  list(): ConnectionConfig[] {
    return this.store.read().connections.map((stored) => this.fromStored(stored));
  }

  get(id: string): ConnectionConfig | undefined {
    return this.list().find((c) => c.id === id);
  }

  /** Creates or updates a connection and returns the saved version. */
  save(connection: ConnectionConfig): ConnectionConfig {
    return this.saveAll([connection])[0];
  }

  /** Creates or updates several connections (matched by id) with a single write. */
  saveAll(list: ConnectionConfig[]): ConnectionConfig[] {
    const connections = this.list();
    const now = new Date().toISOString();
    const savedList = list.map((connection) => {
      const saved: ConnectionConfig = {
        ...connection,
        id: connection.id || randomUUID(),
        name: String(connection.name ?? '').trim() || 'Untitled connection',
        logo: sanitizeThumbnail(connection.logo),
        createdAt: connection.createdAt || now,
        updatedAt: now,
      };
      const index = connections.findIndex((c) => c.id === saved.id);
      if (index >= 0) connections[index] = saved;
      else connections.push(saved);
      return saved;
    });
    this.store.write({ version: 1, connections });
    return savedList;
  }

  delete(id: string): void {
    this.store.write({ version: 1, connections: this.list().filter((c) => c.id !== id) });
  }

  /** Encrypts a file written by an older version. Returns `true` when it was rewritten. */
  encryptAtRest(): boolean {
    if (!this.store.encryptIfPlain()) return false;
    // Re-save so passwords encrypted field by field (older format) become plain inside the
    // encrypted file, like everything else.
    this.store.write({ version: 1, connections: this.list() });
    return true;
  }

  private fromStored(stored: StoredConnection): ConnectionConfig {
    const { password, passwordEncrypted, ...rest } = stored;
    if (!password) return rest;
    if (!passwordEncrypted) return { ...rest, password };
    try {
      return { ...rest, password: safeStorage.decryptString(Buffer.from(password, 'base64')) };
    } catch {
      // The keychain changed (e.g. the file was copied from another machine): ask again.
      return { ...rest, password: '' };
    }
  }
}
