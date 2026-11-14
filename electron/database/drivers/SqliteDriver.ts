import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic, SqlValue, Statement } from 'sql.js';
import type { ColumnInfo, ConnectionConfig, QueryResult, TableInfo, TableRef } from '../../../src/shared/types';
import { BaseSqlDriver, MAX_RESULT_ROWS, errorMessage, leadingKeyword } from '../DatabaseDriver';
import type { Executor, RunResult } from '../DatabaseDriver';
import { writeFileAtomic } from '../../storage/atomicWrite';
import { measureBtrees } from './sqliteFile';

/**
 * SQLite support through sql.js (SQLite compiled to WebAssembly).
 *
 * Why sql.js instead of a native module: it needs no C++ build tools and no rebuild
 * per Electron version, so `npm install` just works on Windows, macOS and Linux.
 *
 * Trade-off: sql.js keeps the database in memory. Nest loads the file on connect and
 * writes it back atomically after every statement that may have changed it. Very large
 * files therefore use more memory, and changes made by other programs while the
 * connection is open are overwritten on the next write.
 *
 * Writes are detected with `total_changes()` (this also catches `INSERT ... RETURNING`) and by
 * statements that return no rows (DDL, DML, COMMIT...). While an explicit transaction started
 * in the SQL editor is open, nothing is written; the file is updated when it is committed.
 */

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Loads the WebAssembly module once per process. */
function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    // The wasm binary sits next to the package's main file (sql.js/dist/sql-wasm.js).
    // It is read with fs (which also works inside the packaged app.asar) and handed over
    // directly, so sql.js never has to locate or fetch it by itself.
    const distDir = path.dirname(require.resolve('sql.js'));
    const config = {
      wasmBinary: fs.readFileSync(path.join(distDir, 'sql-wasm.wasm')),
      locateFile: (file: string) => path.join(distDir, file),
    };
    sqlJsPromise = initSqlJs(config as unknown as Parameters<typeof initSqlJs>[0]).catch((error: unknown) => {
      sqlJsPromise = null; // allow a retry
      throw error;
    });
  }
  return sqlJsPromise;
}

/** `Database.iterateStatements` exists since sql.js 1.6; typed here to avoid relying on typings. */
interface IterableDatabase {
  iterateStatements(sql: string): Iterable<Statement>;
}

export class SqliteDriver extends BaseSqlDriver {
  private db: Database | null = null;
  private inTransaction = false;

  constructor(config: ConnectionConfig) {
    super(config);
  }

  private get filePath(): string {
    const file = this.config.filePath?.trim();
    if (!file) throw new Error('No SQLite file selected.');
    return file;
  }

  private get database(): Database {
    if (!this.db) throw new Error('The SQLite database is not open.');
    return this.db;
  }

  async connect(): Promise<string> {
    const SQL = await loadSqlJs();
    const file = this.filePath;

    if (fs.existsSync(file)) {
      this.db = new SQL.Database(fs.readFileSync(file));
    } else {
      // Same behaviour as the sqlite3 CLI: a missing file becomes a new database.
      fs.mkdirSync(path.dirname(file), { recursive: true });
      this.db = new SQL.Database();
      this.persist();
    }

    // Validates that the file really is a SQLite database (throws otherwise).
    const version = this.database.exec('SELECT sqlite_version()');
    return `SQLite ${String(version[0]?.values[0]?.[0] ?? '')}`.trim();
  }

  async disconnect(): Promise<void> {
    // An open, uncommitted transaction is discarded, like closing a session on any database.
    this.db?.close();
    this.db = null;
  }

  async listSchemas(): Promise<string[]> {
    const result = await this.run('PRAGMA database_list');
    // Columns: seq, name, file
    return result.rows.map((row) => String(row[1])).filter((name) => name !== 'temp');
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const qualifiedSchema = this.quoteIdentifier(schema);
    const result = await this.run(
      `SELECT name, type FROM ${qualifiedSchema}.sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    );
    const tables: TableInfo[] = result.rows.map((row) => ({ name: String(row[0]), type: row[1] === 'view' ? 'view' : 'table' }));

    // Exact row counts are cheap here: sql.js keeps the whole database in memory.
    for (const table of tables) {
      if (table.type !== 'table') continue;
      try {
        const count = this.runSync(`SELECT COUNT(*) FROM ${qualifiedSchema}.${this.quoteIdentifier(table.name)}`, []);
        table.rowCount = Number(count.rows[0]?.[0] ?? 0);
        table.rowCountExact = true;
      } catch {
        /* e.g. a virtual table whose module is not available */
      }
    }
    if (schema === 'main') this.addDiskSizes(tables);
    return tables;
  }

  /** Adds the disk space of each table (its own pages plus its indexes), read from the file. */
  private addDiskSizes(tables: TableInfo[]): void {
    const file = this.config.filePath;
    if (!file || !fs.existsSync(file)) return;
    try {
      const objects = this.runSync(`SELECT tbl_name, rootpage FROM "main".sqlite_master WHERE rootpage > 0`, []).rows;
      const sizes = measureBtrees(file, objects.map((row) => Number(row[1])));
      const totals = new Map<string, number>();
      for (const [owner, root] of objects) {
        totals.set(String(owner), (totals.get(String(owner)) ?? 0) + (sizes.get(Number(root)) ?? 0));
      }
      for (const table of tables) {
        if (table.type === 'table' && totals.has(table.name)) table.sizeBytes = totals.get(table.name);
      }
    } catch (error) {
      console.warn('[sqlite] Could not measure table sizes:', errorMessage(error));
    }
  }

  async listColumns(ref: TableRef): Promise<ColumnInfo[]> {
    const result = await this.run(
      `PRAGMA ${this.quoteIdentifier(ref.schema)}.table_info(${this.quoteIdentifier(ref.table)})`,
    );
    // Columns: cid, name, type, notnull, dflt_value, pk
    return result.rows.map((row) => ({
      name: String(row[1]),
      type: String(row[2] || ''),
      nullable: Number(row[3]) === 0,
      defaultValue: row[4] === null ? null : String(row[4]),
      primaryKey: Number(row[5]) > 0,
    }));
  }

  async executeScript(sql: string): Promise<QueryResult[]> {
    const db = this.database;
    const results: QueryResult[] = [];
    const changesBefore = this.totalChanges();
    let mutated = false;

    try {
      for (const statement of (db as unknown as IterableDatabase).iterateStatements(sql)) {
        const started = performance.now();
        try {
          const columns = statement.getColumnNames();
          const rows: unknown[][] = [];
          let truncated = false;
          while (statement.step()) {
            if (rows.length >= MAX_RESULT_ROWS) {
              truncated = true;
              break;
            }
            rows.push(statement.get());
          }
          const returnsRows = columns.length > 0;
          if (!returnsRows) mutated = true;

          results.push({
            columns,
            rows,
            affectedRows: returnsRows ? null : db.getRowsModified(),
            command: leadingKeyword(statement.getSQL()),
            durationMs: performance.now() - started,
            truncated,
          });
        } finally {
          statement.free();
        }
      }
    } finally {
      if (!this.inTransaction && (mutated || this.totalChanges() !== changesBefore)) this.persist();
    }

    return results;
  }

  protected quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  protected placeholder(): string {
    return '?';
  }

  protected async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    if (this.inTransaction) return this.runSync(sql, params);
    const changesBefore = this.totalChanges();
    const result = this.runSync(sql, params);
    if (result.columns.length === 0 || this.totalChanges() !== changesBefore) this.persist();
    return result;
  }

  protected async transaction<T>(work: (exec: Executor) => Promise<T>): Promise<T> {
    const db = this.database;
    db.run('BEGIN');
    this.inTransaction = true;
    try {
      const value = await work(async (sql, params = []) => this.runSync(sql, params));
      db.run('COMMIT');
      return value;
    } catch (error) {
      try {
        db.run('ROLLBACK');
      } catch {
        /* the transaction may already be closed */
      }
      throw error;
    } finally {
      this.inTransaction = false;
      this.persist();
    }
  }

  /** Executes one statement synchronously and collects its rows. */
  private runSync(sql: string, params: unknown[]): RunResult {
    const statement = this.database.prepare(sql);
    try {
      if (params.length) statement.bind(params.map(toSqlValue));
      const columns = statement.getColumnNames();
      const rows: unknown[][] = [];
      while (statement.step()) rows.push(statement.get());
      return {
        columns,
        rows,
        affectedRows: columns.length === 0 ? this.database.getRowsModified() : null,
      };
    } finally {
      statement.free();
    }
  }

  /** Rows changed since the database was (re)opened; detects writes that also return rows. */
  private totalChanges(): number {
    const result = this.database.exec('SELECT total_changes()');
    return Number(result[0]?.values[0]?.[0] ?? 0);
  }

  /** Writes the in-memory database back to disk atomically (flushed temp file + rename). */
  private persist(): void {
    if (!this.db) return;
    const file = this.filePath;
    let data: Uint8Array;
    try {
      data = this.db.export();
    } catch (error) {
      // sql.js cannot export while an explicit transaction (BEGIN in the SQL editor) is open.
      // Nothing is lost: the file is written again when the transaction is committed.
      if (/busy or locked/i.test(errorMessage(error))) return;
      throw error;
    }
    // Crash-safe: flushed temp file renamed over the database, retried while a sync tool
    // (e.g. OneDrive) or an antivirus briefly locks it. Never written in place.
    writeFileAtomic(file, data, '.nest-tmp');
  }
}

/** Converts a JavaScript value into something sql.js can bind. */
function toSqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}
