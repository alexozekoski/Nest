import { computed, ref } from 'vue';
import { createId } from '@/utils/id';

/** A tab showing one table or view (data + structure). */
export interface TableTabState {
  id: string;
  kind: 'table';
  connectionId: string;
  schema: string;
  table: string;
  tableType: 'table' | 'view';
}

/** A free SQL editor tab bound to one connection. */
export interface SqlTabState {
  id: string;
  kind: 'sql';
  connectionId: string;
  title: string;
  sql: string;
}

export type DatabaseTab = TableTabState | SqlTabState;

const tabs = ref<DatabaseTab[]>([]);
const activeId = ref<string | null>(null);
let sqlCounter = 0;

const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);

function openTable(connectionId: string, schema: string, table: string, tableType: 'table' | 'view'): void {
  const existing = tabs.value.find(
    (t) => t.kind === 'table' && t.connectionId === connectionId && t.schema === schema && t.table === table,
  );
  if (existing) {
    activeId.value = existing.id;
    return;
  }
  const tab: TableTabState = { id: createId(), kind: 'table', connectionId, schema, table, tableType };
  tabs.value.push(tab);
  activeId.value = tab.id;
}

function openSql(connectionId: string, sql = ''): void {
  sqlCounter++;
  const tab: SqlTabState = { id: createId(), kind: 'sql', connectionId, title: `SQL ${sqlCounter}`, sql };
  tabs.value.push(tab);
  activeId.value = tab.id;
}

function close(id: string): void {
  const index = tabs.value.findIndex((t) => t.id === id);
  if (index < 0) return;
  tabs.value.splice(index, 1);
  if (activeId.value === id) {
    const neighbour = tabs.value[index] ?? tabs.value[index - 1];
    activeId.value = neighbour?.id ?? null;
  }
}

/** Closes every tab matching the predicate (e.g. all tabs of a deleted connection). */
function closeWhere(predicate: (tab: DatabaseTab) => boolean): void {
  for (const tab of tabs.value.filter(predicate)) close(tab.id);
}

/** Open tabs of the database workspace. */
export function useDatabaseTabs() {
  return { tabs, activeId, activeTab, openTable, openSql, close, closeWhere };
}
