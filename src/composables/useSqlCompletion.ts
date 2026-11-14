import { reactive } from 'vue';
import { api } from '@/api';
import type { CompletionList } from '@/components/common/types';
import { completeSql, tableKey } from '@/shared/sqlComplete';
import type { SqlSchemaInfo, SqlSchemaTable } from '@/shared/sqlComplete';
import { schemaKey, useConnections } from './useConnections';

/** Columns per connection id, then per {@link tableKey}. Shared by every SQL editor. */
const columnsCache = reactive<Record<string, Record<string, { name: string; type: string }[]>>>({});
const pendingTables = new Map<string, Promise<unknown>>();
/** Schemas whose tables are loaded for suggestions (the first ones; others load in the background). */
const MAX_SCHEMAS = 15;

/**
 * Autocompletion for the SQL editor of one connection: keywords and functions always; table,
 * view and column names once the connection is open. Table lists come from (and fill) the same
 * cache as the explorer tree; columns are fetched the first time a table is used in a statement.
 */
export function useSqlCompletion(connectionId: () => string) {
  const { getConnection, status, schemas, tables, loadTables } = useConnections();

  function defaultSchema(id: string): string | undefined {
    const connection = getConnection(id);
    const list = schemas[id] ?? [];
    if (connection?.type === 'postgres') return list.includes('public') ? 'public' : list[0];
    if (connection?.type === 'mysql') return connection.database && list.includes(connection.database) ? connection.database : list[0];
    return list[0] ?? 'main';
  }

  /** Starts loading the table lists that are not cached yet; resolves once the default schema is loaded. */
  async function ensureTables(id: string): Promise<void> {
    const list = schemas[id] ?? [];
    const first = defaultSchema(id);
    const ordered = (first ? [first, ...list.filter((s) => s !== first)] : list).slice(0, MAX_SCHEMAS);
    let waitFor: Promise<unknown> | undefined;
    for (const schema of ordered) {
      const key = schemaKey(id, schema);
      if (tables[key]) continue;
      let pending = pendingTables.get(key);
      if (!pending) {
        pending = loadTables(id, schema)
          .catch(() => [])
          .finally(() => pendingTables.delete(key));
        pendingTables.set(key, pending);
      }
      if (schema === first) waitFor = pending;
    }
    if (waitFor) await waitFor;
  }

  function schemaInfo(id: string): SqlSchemaInfo {
    const connection = getConnection(id);
    const list = status[id] === 'connected' ? (schemas[id] ?? []) : [];
    const known: SqlSchemaTable[] = list.flatMap((schema) =>
      (tables[schemaKey(id, schema)] ?? []).map((t) => ({ schema, name: t.name, type: t.type })),
    );
    return {
      dialect: connection?.type ?? 'postgres',
      defaultSchema: defaultSchema(id),
      schemas: list,
      tables: known,
      columns: columnsCache[id] ?? {},
    };
  }

  async function loadColumns(id: string, missing: SqlSchemaTable[]): Promise<void> {
    const cache = (columnsCache[id] ??= {});
    await Promise.all(
      missing.map(async (table) => {
        const key = tableKey(table.schema, table.name);
        try {
          const columns = await api.db.columns(id, { schema: table.schema, table: table.name });
          cache[key] = columns.map((c) => ({ name: c.name, type: c.type }));
        } catch {
          cache[key] = [];
        }
      }),
    );
  }

  async function completer(text: string, cursor: number, explicit: boolean): Promise<CompletionList | null> {
    const id = connectionId();
    const connected = status[id] === 'connected';
    if (connected) await ensureTables(id);
    let result = completeSql(text, cursor, schemaInfo(id), explicit);
    if (connected && result?.missingColumns.length) {
      await loadColumns(id, result.missingColumns);
      result = completeSql(text, cursor, schemaInfo(id), explicit);
    }
    return result;
  }

  /** Forgets cached columns and reloads table lists, e.g. after CREATE / ALTER / DROP. */
  async function refresh(): Promise<void> {
    const id = connectionId();
    delete columnsCache[id];
    if (status[id] !== 'connected') return;
    await Promise.all((schemas[id] ?? []).filter((s) => tables[schemaKey(id, s)]).map((s) => loadTables(id, s).catch(() => [])));
  }

  return { completer, refresh };
}
