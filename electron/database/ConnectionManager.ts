import fs from 'node:fs';
import type { ConnectionConfig } from '../../src/shared/types';
import type { DatabaseDriver } from './DatabaseDriver';
import { MysqlDriver } from './drivers/MysqlDriver';
import { PostgresDriver } from './drivers/PostgresDriver';
import { SqliteDriver } from './drivers/SqliteDriver';

/** Creates the driver that matches a connection's engine. */
export function createDriver(config: ConnectionConfig): DatabaseDriver {
  switch (config.type) {
    case 'sqlite':
      return new SqliteDriver(config);
    case 'postgres':
      return new PostgresDriver(config);
    case 'mysql':
      return new MysqlDriver(config);
    default:
      throw new Error(`Unsupported database type: ${String((config as { type: unknown }).type)}`);
  }
}

/**
 * Keeps track of the open database sessions, one driver per saved connection.
 */
export class ConnectionManager {
  private readonly drivers = new Map<string, DatabaseDriver>();

  /**
   * @param resolveConfig Looks up a saved connection by id (with its decrypted password).
   */
  constructor(private readonly resolveConfig: (id: string) => ConnectionConfig | undefined) {}

  /** Tries a connection without keeping it open. Returns the server version. */
  async test(config: ConnectionConfig): Promise<string> {
    if (config.type === 'sqlite' && config.filePath && !fs.existsSync(config.filePath)) {
      return 'The file does not exist yet. A new SQLite database will be created when you connect.';
    }
    const driver = createDriver(config);
    try {
      return await driver.connect();
    } finally {
      await driver.disconnect().catch(() => undefined);
    }
  }

  /** Opens (or re-opens) a saved connection. Returns the server version. */
  async connect(id: string): Promise<string> {
    const config = this.resolveConfig(id);
    if (!config) throw new Error('Connection not found. It may have been deleted.');

    await this.disconnect(id);
    const driver = createDriver(config);
    const version = await driver.connect();
    this.drivers.set(id, driver);
    return version;
  }

  async disconnect(id: string): Promise<void> {
    const driver = this.drivers.get(id);
    if (!driver) return;
    this.drivers.delete(id);
    await driver.disconnect().catch((error: unknown) => console.warn('[db] disconnect failed:', error));
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.drivers.keys()].map((id) => this.disconnect(id)));
  }

  /** Returns the live driver for a connection or throws if it is not connected. */
  get(id: string): DatabaseDriver {
    const driver = this.drivers.get(id);
    if (!driver) throw new Error('This connection is not open. Connect to it first.');
    return driver;
  }

  isConnected(id: string): boolean {
    return this.drivers.has(id);
  }
}
