import { createPool } from 'mysql2/promise';
import type { Pool, PoolConnection } from 'mysql2/promise';
import type { ColumnInfo, ConnectionConfig, QueryResult, TableInfo, TableRef } from '../../../src/shared/types';
import { BaseSqlDriver, MAX_RESULT_ROWS, leadingKeyword } from '../DatabaseDriver';
import type { Executor, RunResult } from '../DatabaseDriver';

/** Field metadata returned by mysql2 for statements that produce rows. */
interface Field {
  name: string;
}

/** OK packet returned by mysql2 for statements that do not produce rows. */
interface ResultHeader {
  affectedRows: number;
  insertId?: number;
}

/** Anything that can run a query: the pool or one connection. */
interface Queryable {
  query(options: { sql: string; rowsAsArray?: boolean }, values?: unknown[]): Promise<unknown>;
}

const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);

/** MySQL / MariaDB support through mysql2. */
export class MysqlDriver extends BaseSqlDriver {
  private pool: Pool | null = null;
  /** Dedicated connection for the SQL editor, so session state (USE, variables...) persists. */
  private sessionConnection: PoolConnection | null = null;

  constructor(config: ConnectionConfig) {
    super(config);
  }

  private get activePool(): Pool {
    if (!this.pool) throw new Error('Not connected to MySQL.');
    return this.pool;
  }

  async connect(): Promise<string> {
    const { host, port, user, password, database, ssl } = this.config;
    this.pool = createPool({
      host: host || 'localhost',
      port: port || 3306,
      user: user || undefined,
      password: password || undefined,
      database: database || undefined,
      ssl: ssl ? { rejectUnauthorized: false } : undefined,
      connectionLimit: 4,
      connectTimeout: 10_000,
      // Let the SQL editor run scripts with several statements.
      multipleStatements: true,
      // Keep dates as the exact strings stored by MySQL (no time-zone conversion).
      dateStrings: true,
      // Avoid precision loss for BIGINT / DECIMAL.
      supportBigNumbers: true,
      bigNumberStrings: true,
    });

    try {
      const result = await this.run('SELECT VERSION()');
      const version = String(result.rows[0]?.[0] ?? '');
      return version.toLowerCase().includes('mariadb') ? `MariaDB ${version}` : `MySQL ${version}`;
    } catch (error) {
      await this.disconnect();
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.sessionConnection?.release();
    this.sessionConnection = null;
    const pool = this.pool;
    this.pool = null;
    await pool?.end();
  }

  async listSchemas(): Promise<string[]> {
    const result = await this.run('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME');
    const configured = this.config.database;
    return result.rows
      .map((row) => String(row[0]))
      .filter((name) => !SYSTEM_SCHEMAS.has(name.toLowerCase()) || name === configured);
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    // TABLE_ROWS is exact for MyISAM and an estimate for InnoDB; sizes include indexes.
    const result = await this.run(
      `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, DATA_LENGTH + INDEX_LENGTH, ENGINE
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [schema],
    );
    return result.rows.map((row) => {
      const isView = String(row[1]).toUpperCase().includes('VIEW');
      return {
        name: String(row[0]),
        type: isView ? 'view' : 'table',
        rowCount: isView || row[2] === null ? null : Number(row[2]),
        rowCountExact: String(row[4] ?? '').toUpperCase() === 'MYISAM',
        sizeBytes: isView || row[3] === null ? null : Number(row[3]),
      };
    });
  }

  async listColumns(ref: TableRef): Promise<ColumnInfo[]> {
    const result = await this.run(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [ref.schema, ref.table],
    );
    return result.rows.map((row) => ({
      name: String(row[0]),
      type: String(row[1]),
      nullable: String(row[2]).toUpperCase() === 'YES',
      defaultValue: row[3] === null ? null : String(row[3]),
      primaryKey: String(row[4]).toUpperCase() === 'PRI',
      extra: row[5] ? String(row[5]) : undefined,
    }));
  }

  async executeScript(sql: string): Promise<QueryResult[]> {
    const connection = await this.session();
    const started = performance.now();
    const [result, fields] = (await connection.query({ sql, rowsAsArray: true })) as unknown as [unknown, unknown];
    const durationMs = performance.now() - started;

    // With multipleStatements, mysql2 returns one entry per statement and `fields` becomes
    // an array of arrays (or undefined for statements without rows).
    const isMulti =
      Array.isArray(fields) && fields.length > 0 && fields.every((f) => f === undefined || f === null || Array.isArray(f));

    if (isMulti) {
      return (result as unknown[]).map((entry, i) => toQueryResult(entry, (fields as unknown[])[i], durationMs, null));
    }
    return [toQueryResult(result, fields, durationMs, leadingKeyword(sql))];
  }

  protected quoteIdentifier(name: string): string {
    return `\`${name.replace(/`/g, '``')}\``;
  }

  protected placeholder(): string {
    return '?';
  }

  protected insertDefaultsSql(table: string): string {
    return `INSERT INTO ${table} () VALUES ()`;
  }

  protected async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    return runOn(this.activePool as unknown as Queryable, sql, params);
  }

  protected async transaction<T>(work: (exec: Executor) => Promise<T>): Promise<T> {
    const connection = await this.activePool.getConnection();
    try {
      await connection.beginTransaction();
      const value = await work((sql, params = []) => runOn(connection as unknown as Queryable, sql, params));
      await connection.commit();
      return value;
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Returns (and lazily opens) the dedicated SQL editor connection. */
  private async session(): Promise<PoolConnection> {
    if (this.sessionConnection) {
      try {
        await this.sessionConnection.ping();
        return this.sessionConnection;
      } catch {
        this.sessionConnection.release();
        this.sessionConnection = null;
      }
    }
    this.sessionConnection = await this.activePool.getConnection();
    return this.sessionConnection;
  }
}

/** Runs one parameterised statement and normalises the mysql2 result. */
async function runOn(target: Queryable, sql: string, params: unknown[]): Promise<RunResult> {
  const [result, fields] = (await target.query({ sql, rowsAsArray: true }, params.map(toMysqlValue))) as [
    unknown,
    unknown,
  ];
  if (Array.isArray(result)) {
    return { columns: fieldNames(fields), rows: result as unknown[][], affectedRows: null };
  }
  return { columns: [], rows: [], affectedRows: (result as ResultHeader).affectedRows ?? 0 };
}

function toQueryResult(result: unknown, fields: unknown, durationMs: number, command: string | null): QueryResult {
  if (Array.isArray(result)) {
    const rows = result as unknown[][];
    return {
      columns: fieldNames(fields),
      rows: rows.slice(0, MAX_RESULT_ROWS),
      affectedRows: null,
      command: command ?? 'SELECT',
      durationMs,
      truncated: rows.length > MAX_RESULT_ROWS,
    };
  }
  return {
    columns: [],
    rows: [],
    affectedRows: (result as ResultHeader | undefined)?.affectedRows ?? 0,
    command: command ?? 'OK',
    durationMs,
    truncated: false,
  };
}

function fieldNames(fields: unknown): string[] {
  return Array.isArray(fields) ? (fields as Field[]).map((f) => f.name) : [];
}

/** Normalises values received from the renderer before binding them. */
function toMysqlValue(value: unknown): unknown {
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    // mysql2 would expand plain objects into "key = value" lists; JSON columns need a string.
    return JSON.stringify(value);
  }
  return value;
}
