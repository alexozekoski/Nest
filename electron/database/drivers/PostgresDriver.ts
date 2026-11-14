import { Pool, types } from 'pg';
import type { PoolClient } from 'pg';
import type { ColumnInfo, ConnectionConfig, QueryResult, TableInfo, TableRef } from '../../../src/shared/types';
import { BaseSqlDriver, MAX_RESULT_ROWS, leadingKeyword } from '../DatabaseDriver';
import type { Executor, RunResult } from '../DatabaseDriver';

/*
 * Return date and time values exactly as PostgreSQL sends them instead of converting
 * them to JavaScript Date objects. This avoids time-zone shifts in the grid and lets
 * edited rows be matched by their original value.
 */
const RAW_TEXT_TYPES = [
  1082, // date
  1083, // time
  1114, // timestamp
  1184, // timestamptz
  1266, // timetz
];
for (const oid of RAW_TEXT_TYPES) types.setTypeParser(oid, (value: string) => value);

/** Shape of a pg result when `rowMode: 'array'` is used. */
interface ArrayResult {
  command: string;
  rowCount: number | null;
  fields: { name: string }[];
  rows: unknown[][];
}

/** PostgreSQL support through node-postgres (`pg`). */
export class PostgresDriver extends BaseSqlDriver {
  private pool: Pool | null = null;
  /** Dedicated connection for the SQL editor, so session state (SET, BEGIN...) persists. */
  private sessionClient: PoolClient | null = null;

  constructor(config: ConnectionConfig) {
    super(config);
  }

  private get activePool(): Pool {
    if (!this.pool) throw new Error('Not connected to PostgreSQL.');
    return this.pool;
  }

  async connect(): Promise<string> {
    const { host, port, user, password, database, ssl } = this.config;
    this.pool = new Pool({
      host: host || 'localhost',
      port: port || 5432,
      user: user || undefined,
      password: password || undefined,
      database: database || undefined,
      ssl: ssl ? { rejectUnauthorized: false } : undefined,
      max: 4,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 60_000,
      application_name: 'Nest',
    });
    // Without a listener, an idle client error (e.g. server restart) would crash the app.
    this.pool.on('error', (error) => console.warn('[postgres] idle client error:', error.message));

    try {
      const result = await this.run('SELECT version()');
      return String(result.rows[0]?.[0] ?? 'PostgreSQL').split(',')[0];
    } catch (error) {
      await this.disconnect();
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.sessionClient?.release();
    this.sessionClient = null;
    const pool = this.pool;
    this.pool = null;
    await pool?.end();
  }

  async listSchemas(): Promise<string[]> {
    const result = await this.run(
      `SELECT nspname FROM pg_catalog.pg_namespace
       WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%'
       ORDER BY nspname = 'public' DESC, nspname`,
    );
    return result.rows.map((row) => String(row[0]));
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const result = await this.run(
      // reltuples is the planner's row estimate (-1 = never analyzed); the size includes
      // indexes and TOAST data. Both are cheap to read, unlike COUNT(*) on large tables.
      `SELECT c.relname,
              CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END,
              CASE WHEN c.relkind IN ('r', 'm') AND c.reltuples >= 0 THEN c.reltuples::bigint END,
              CASE WHEN c.relkind IN ('r', 'm') THEN pg_catalog.pg_total_relation_size(c.oid) END
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       ORDER BY c.relname`,
      [schema],
    );
    return result.rows.map((row) => ({
      name: String(row[0]),
      type: row[1] === 'view' ? 'view' : 'table',
      rowCount: row[2] === null || row[2] === undefined ? null : Number(row[2]),
      rowCountExact: false,
      sizeBytes: row[3] === null || row[3] === undefined ? null : Number(row[3]),
    }));
  }

  async listColumns(ref: TableRef): Promise<ColumnInfo[]> {
    const result = await this.run(
      `SELECT a.attname,
              pg_catalog.format_type(a.atttypid, a.atttypmod),
              NOT a.attnotnull,
              pg_catalog.pg_get_expr(d.adbin, d.adrelid),
              COALESCE(i.indisprimary, false),
              CASE WHEN a.attidentity IN ('a', 'd') THEN 'identity' ELSE '' END
       FROM pg_catalog.pg_attribute a
       JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       LEFT JOIN pg_catalog.pg_index i ON i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)
       WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY a.attnum`,
      [ref.schema, ref.table],
    );
    return result.rows.map((row) => ({
      name: String(row[0]),
      type: String(row[1]),
      nullable: Boolean(row[2]),
      defaultValue: row[3] === null ? null : String(row[3]),
      primaryKey: Boolean(row[4]),
      extra: row[5] ? String(row[5]) : undefined,
    }));
  }

  async executeScript(sql: string): Promise<QueryResult[]> {
    const client = await this.session();
    const started = performance.now();
    // Without bound values pg uses the simple query protocol, which accepts several statements.
    const raw = (await client.query({ text: sql, rowMode: 'array' })) as unknown;
    const durationMs = performance.now() - started;
    const list = (Array.isArray(raw) ? raw : [raw]) as ArrayResult[];

    return list.map((result) => {
      const returnsRows = result.fields.length > 0;
      return {
        columns: result.fields.map((f) => f.name),
        rows: result.rows.slice(0, MAX_RESULT_ROWS),
        affectedRows: returnsRows ? null : result.rowCount,
        command: result.command || leadingKeyword(sql),
        durationMs,
        truncated: result.rows.length > MAX_RESULT_ROWS,
      };
    });
  }

  protected quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  protected placeholder(position: number): string {
    return `$${position}`;
  }

  protected async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    const result = (await this.activePool.query({
      text: sql,
      values: params.map(toPgValue),
      rowMode: 'array',
    })) as unknown as ArrayResult;
    return toRunResult(result);
  }

  protected async transaction<T>(work: (exec: Executor) => Promise<T>): Promise<T> {
    const client = await this.activePool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(async (sql, params = []) => {
        const result = (await client.query({
          text: sql,
          values: params.map(toPgValue),
          rowMode: 'array',
        })) as unknown as ArrayResult;
        return toRunResult(result);
      });
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Returns (and lazily opens) the dedicated SQL editor connection. */
  private async session(): Promise<PoolClient> {
    if (this.sessionClient) return this.sessionClient;
    const client = await this.activePool.connect();
    client.on('error', () => {
      // Drop a broken session; the next query opens a fresh one.
      if (this.sessionClient === client) this.sessionClient = null;
      client.release(true);
    });
    this.sessionClient = client;
    return client;
  }
}

function toRunResult(result: ArrayResult): RunResult {
  const returnsRows = result.fields.length > 0;
  return {
    columns: result.fields.map((f) => f.name),
    rows: result.rows,
    affectedRows: returnsRows ? null : result.rowCount,
  };
}

/** Normalises values received from the renderer before binding them. */
function toPgValue(value: unknown): unknown {
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    // JSON / JSONB values arrive as objects; arrays are kept so pg can send them as SQL arrays.
    return Array.isArray(value) ? value : JSON.stringify(value);
  }
  return value;
}
