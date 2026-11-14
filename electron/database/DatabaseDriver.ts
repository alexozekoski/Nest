import type {
  ChangeSummary,
  ColumnDefinition,
  ColumnInfo,
  ConnectionConfig,
  PageRequest,
  QueryResult,
  RowChangeSet,
  RowKey,
  TableInfo,
  TablePage,
  TableRef,
} from '../../src/shared/types';

/** Maximum number of rows returned per result set by the SQL editor. */
export const MAX_RESULT_ROWS = 5000;

/** Common contract implemented by every database engine. */
export interface DatabaseDriver {
  readonly config: ConnectionConfig;

  /** Opens the connection and returns a human readable server version. */
  connect(): Promise<string>;
  disconnect(): Promise<void>;

  listSchemas(): Promise<string[]>;
  listTables(schema: string): Promise<TableInfo[]>;
  listColumns(ref: TableRef): Promise<ColumnInfo[]>;

  getRows(ref: TableRef, page: PageRequest): Promise<TablePage>;
  /** Runs a script that may contain several statements. */
  executeScript(sql: string): Promise<QueryResult[]>;
  applyChanges(ref: TableRef, changes: RowChangeSet): Promise<ChangeSummary>;

  createTable(ref: TableRef, columns: ColumnDefinition[]): Promise<void>;
  dropTable(ref: TableRef, kind: 'table' | 'view'): Promise<void>;
  addColumn(ref: TableRef, column: ColumnDefinition): Promise<void>;
  renameColumn(ref: TableRef, from: string, to: string): Promise<void>;
  dropColumn(ref: TableRef, column: string): Promise<void>;
}

/** Outcome of a single parameterised statement. */
export interface RunResult {
  columns: string[];
  rows: unknown[][];
  affectedRows: number | null;
}

/** Executes one parameterised statement on a specific connection. */
export type Executor = (sql: string, params?: unknown[]) => Promise<RunResult>;

/**
 * Base class with the SQL generation shared by all engines.
 *
 * Subclasses only provide the dialect details (identifier quoting, placeholders)
 * and the low-level execution primitives. All user supplied identifiers are quoted
 * and all values are passed as bound parameters.
 */
export abstract class BaseSqlDriver implements DatabaseDriver {
  constructor(readonly config: ConnectionConfig) {}

  abstract connect(): Promise<string>;
  abstract disconnect(): Promise<void>;
  abstract listSchemas(): Promise<string[]>;
  abstract listTables(schema: string): Promise<TableInfo[]>;
  abstract listColumns(ref: TableRef): Promise<ColumnInfo[]>;
  abstract executeScript(sql: string): Promise<QueryResult[]>;

  /** Quotes an identifier (table, column, schema) for this dialect. */
  protected abstract quoteIdentifier(name: string): string;

  /** Returns the bound-parameter placeholder for a 1-based position. */
  protected abstract placeholder(position: number): string;

  /** Runs a statement outside of any explicit transaction. */
  protected abstract run(sql: string, params?: unknown[]): Promise<RunResult>;

  /** Runs `work` inside a transaction on a single connection; rolls back on error. */
  protected abstract transaction<T>(work: (exec: Executor) => Promise<T>): Promise<T>;

  /** SQL for inserting a row made only of default values. */
  protected insertDefaultsSql(table: string): string {
    return `INSERT INTO ${table} DEFAULT VALUES`;
  }

  /* ------------------------------------------------------------------------ */
  /*                                   Data                                   */
  /* ------------------------------------------------------------------------ */

  async getRows(ref: TableRef, page: PageRequest): Promise<TablePage> {
    const columns = await this.listColumns(ref);
    const table = this.qualify(ref);
    const limit = clampInteger(page.limit, 1, 10000);
    const offset = clampInteger(page.offset, 0, Number.MAX_SAFE_INTEGER);

    const selectList = columns.length ? columns.map((c) => this.quoteIdentifier(c.name)).join(', ') : '*';
    let sql = `SELECT ${selectList} FROM ${table}`;

    const order = page.orderBy;
    if (order && columns.some((c) => c.name === order.column)) {
      sql += ` ORDER BY ${this.quoteIdentifier(order.column)} ${order.direction === 'desc' ? 'DESC' : 'ASC'}`;
    }
    sql += ` LIMIT ${limit} OFFSET ${offset}`;

    const data = await this.run(sql);
    const count = await this.run(`SELECT COUNT(*) FROM ${table}`);

    return {
      columns,
      rows: data.rows,
      totalRows: Number(count.rows[0]?.[0] ?? 0),
      offset,
      limit,
    };
  }

  /**
   * Applies inserts, updates and deletes atomically.
   *
   * Updates and deletes must affect exactly one row; otherwise the whole change set is
   * rolled back. This protects tables without a primary key, where a row is matched by
   * all of its values and duplicates could be changed by accident.
   */
  async applyChanges(ref: TableRef, changes: RowChangeSet): Promise<ChangeSummary> {
    const table = this.qualify(ref);

    return this.transaction(async (exec) => {
      const summary: ChangeSummary = { inserted: 0, updated: 0, deleted: 0 };

      for (const key of changes.deletes) {
        const where = this.buildWhere(key, 1);
        const result = await exec(`DELETE FROM ${table} WHERE ${where.sql}`, where.params);
        assertSingleRow(result.affectedRows, 'delete');
        summary.deleted++;
      }

      for (const update of changes.updates) {
        const entries = Object.entries(update.values);
        if (!entries.length) continue;
        const assignments = entries.map(([column], i) => `${this.quoteIdentifier(column)} = ${this.placeholder(i + 1)}`);
        const where = this.buildWhere(update.key, entries.length + 1);
        const result = await exec(`UPDATE ${table} SET ${assignments.join(', ')} WHERE ${where.sql}`, [
          ...entries.map(([, value]) => value),
          ...where.params,
        ]);
        assertSingleRow(result.affectedRows, 'update');
        summary.updated++;
      }

      for (const values of changes.inserts) {
        const entries = Object.entries(values);
        if (!entries.length) {
          await exec(this.insertDefaultsSql(table));
        } else {
          const columns = entries.map(([column]) => this.quoteIdentifier(column)).join(', ');
          const placeholders = entries.map((_, i) => this.placeholder(i + 1)).join(', ');
          await exec(
            `INSERT INTO ${table} (${columns}) VALUES (${placeholders})`,
            entries.map(([, value]) => value),
          );
        }
        summary.inserted++;
      }

      return summary;
    });
  }

  /* ------------------------------------------------------------------------ */
  /*                                 Structure                                */
  /* ------------------------------------------------------------------------ */

  async createTable(ref: TableRef, columns: ColumnDefinition[]): Promise<void> {
    if (!ref.table.trim()) throw new Error('Table name is required.');
    if (!columns.length) throw new Error('A table needs at least one column.');

    const definitions = columns.map((column) => this.columnSql(column));
    const primaryKey = columns.filter((c) => c.primaryKey).map((c) => this.quoteIdentifier(c.name));
    if (primaryKey.length) definitions.push(`PRIMARY KEY (${primaryKey.join(', ')})`);

    await this.run(`CREATE TABLE ${this.qualify(ref)} (\n  ${definitions.join(',\n  ')}\n)`);
  }

  async dropTable(ref: TableRef, kind: 'table' | 'view'): Promise<void> {
    await this.run(`DROP ${kind === 'view' ? 'VIEW' : 'TABLE'} ${this.qualify(ref)}`);
  }

  async addColumn(ref: TableRef, column: ColumnDefinition): Promise<void> {
    await this.run(`ALTER TABLE ${this.qualify(ref)} ADD COLUMN ${this.columnSql(column)}`);
  }

  async renameColumn(ref: TableRef, from: string, to: string): Promise<void> {
    if (!to.trim()) throw new Error('New column name is required.');
    await this.run(
      `ALTER TABLE ${this.qualify(ref)} RENAME COLUMN ${this.quoteIdentifier(from)} TO ${this.quoteIdentifier(to.trim())}`,
    );
  }

  async dropColumn(ref: TableRef, column: string): Promise<void> {
    await this.run(`ALTER TABLE ${this.qualify(ref)} DROP COLUMN ${this.quoteIdentifier(column)}`);
  }

  /* ------------------------------------------------------------------------ */
  /*                                  Helpers                                 */
  /* ------------------------------------------------------------------------ */

  /** `"schema"."table"` (or the dialect equivalent). */
  protected qualify(ref: TableRef): string {
    return `${this.quoteIdentifier(ref.schema)}.${this.quoteIdentifier(ref.table)}`;
  }

  /** Builds `col = ? AND other IS NULL ...` for a row key. */
  protected buildWhere(key: RowKey, firstPosition: number): { sql: string; params: unknown[] } {
    const entries = Object.entries(key);
    if (!entries.length) throw new Error('Cannot identify the row: no key columns were provided.');

    const params: unknown[] = [];
    const clauses = entries.map(([column, value]) => {
      if (value === null || value === undefined) return `${this.quoteIdentifier(column)} IS NULL`;
      params.push(value);
      return `${this.quoteIdentifier(column)} = ${this.placeholder(firstPosition + params.length - 1)}`;
    });
    return { sql: clauses.join(' AND '), params };
  }

  /** Renders a column definition: `"name" TYPE [NOT NULL] [DEFAULT expr]`. */
  protected columnSql(column: ColumnDefinition): string {
    const name = column.name.trim();
    const type = column.type.trim();
    if (!name) throw new Error('Column name is required.');
    if (!type) throw new Error(`Column "${name}" needs a type.`);
    if (type.includes(';') || (column.defaultValue ?? '').includes(';')) {
      throw new Error('Column type and default value cannot contain ";".');
    }

    let sql = `${this.quoteIdentifier(name)} ${type}`;
    if (!column.nullable) sql += ' NOT NULL';
    if (column.defaultValue && column.defaultValue.trim()) sql += ` DEFAULT ${column.defaultValue.trim()}`;
    return sql;
  }
}

/** Throws unless exactly one row was affected. */
function assertSingleRow(affected: number | null, action: 'update' | 'delete'): void {
  if (affected === null) return;
  if (affected === 0) {
    throw new Error(`Could not ${action} a row: it no longer matches (it may have been changed by someone else).`);
  }
  if (affected > 1) {
    throw new Error(
      `The ${action} would affect ${affected} rows because the table has no unique key for this row. ` +
        'No changes were saved.',
    );
  }
}

function clampInteger(value: number, min: number, max: number): number {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.min(Math.max(n, min), max);
}

/** Returns the first SQL keyword of a statement, skipping comments. */
export function leadingKeyword(sql: string): string {
  const match = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*([a-zA-Z]+)/.exec(sql);
  return match ? match[1].toUpperCase() : 'SQL';
}

/** Converts any thrown value into a readable message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
