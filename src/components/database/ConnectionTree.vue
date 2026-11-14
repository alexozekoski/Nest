<template>
  <aside class="explorer">
    <div class="explorer-header">
      <span class="title">Connections</span>
      <button class="btn btn-ghost btn-icon btn-sm" title="New connection" @click="emit('new-connection')">
        <AppIcon name="plus" />
      </button>
    </div>

    <div class="filter">
      <AppIcon name="search" :size="14" class="filter-icon" />
      <input v-model="filter" class="input input-sm" placeholder="Filter tables…" />
    </div>

    <div class="tree" role="tree">
      <div v-if="!connections.length" class="tree-empty">
        <p>No connections yet.</p>
        <button class="btn btn-sm btn-primary" @click="emit('new-connection')"><AppIcon name="plus" />New connection</button>
      </div>

      <template v-for="conn in connections" :key="conn.id">
        <!-- Connection -->
        <div
          class="node depth-0"
          :class="{ open: isOpen(conn.id) }"
          role="treeitem"
          :aria-expanded="isOpen(conn.id)"
          :title="connectionTooltip(conn)"
          @click="toggleConnection(conn)"
          @contextmenu.prevent="openConnectionMenu($event, conn)"
        >
          <AppIcon :name="isOpen(conn.id) ? 'chevron-down' : 'chevron-right'" :size="14" class="chevron" />
          <EngineIcon :type="conn.type" :custom-logo="conn.logo" :size="16" />
          <span class="label">{{ conn.name }}</span>
          <span v-if="conn.color" class="color-bar" :style="{ background: conn.color }" />
          <span v-if="status[conn.id] === 'connecting'" class="spinner small" />
          <span v-else class="status-dot" :class="status[conn.id] ?? 'disconnected'" />
          <span class="node-actions" @click.stop>
            <button class="btn btn-ghost btn-icon btn-sm" title="New SQL editor" @click="newSql(conn.id)">
              <AppIcon name="terminal" :size="14" />
            </button>
            <button class="btn btn-ghost btn-icon btn-sm" title="More" @click="openConnectionMenu($event, conn)">
              <AppIcon name="more" :size="14" />
            </button>
          </span>
        </div>

        <template v-if="isOpen(conn.id) && status[conn.id] === 'connected'">
          <!-- Schemas (hidden when there is only one, e.g. SQLite "main") -->
          <template v-for="schema in schemas[conn.id] ?? []" :key="schema">
            <div
              v-if="!isFlat(conn.id)"
              class="node depth-1"
              role="treeitem"
              :aria-expanded="isOpen(schemaKey(conn.id, schema))"
              @click="toggleSchema(conn.id, schema)"
              @contextmenu.prevent="openSchemaMenu($event, conn.id, schema)"
            >
              <AppIcon
                :name="isOpen(schemaKey(conn.id, schema)) ? 'chevron-down' : 'chevron-right'"
                :size="14"
                class="chevron"
              />
              <AppIcon name="folder" :size="14" class="schema-icon" />
              <span class="label">{{ schema }}</span>
              <span v-if="loading.has(schemaKey(conn.id, schema))" class="spinner small" />
              <span v-else-if="tables[schemaKey(conn.id, schema)]" class="count">
                {{ tables[schemaKey(conn.id, schema)].length }}
              </span>
              <span class="node-actions" @click.stop>
                <button class="btn btn-ghost btn-icon btn-sm" title="New table" @click="emit('create-table', conn.id, schema)">
                  <AppIcon name="plus" :size="14" />
                </button>
              </span>
            </div>

            <template v-if="isFlat(conn.id) || isOpen(schemaKey(conn.id, schema))">
              <div
                v-for="table in visibleTables(conn.id, schema)"
                :key="table.name"
                class="node table-node"
                :class="isFlat(conn.id) ? 'depth-1' : 'depth-2'"
                role="treeitem"
                :title="tableTooltip(schema, table)"
                @click="openTable(conn.id, schema, table.name, table.type)"
                @contextmenu.prevent="openTableMenu($event, conn.id, schema, table)"
              >
                <AppIcon :name="table.type === 'view' ? 'view' : 'table'" :size="14" class="table-icon" :class="table.type" />
                <span class="label">{{ table.name }}</span>
                <span v-if="tableMeta(table)" class="table-meta">{{ tableMeta(table) }}</span>
              </div>
              <div
                v-if="tables[schemaKey(conn.id, schema)] && !visibleTables(conn.id, schema).length"
                class="node placeholder"
                :class="isFlat(conn.id) ? 'depth-1' : 'depth-2'"
              >
                {{ filter ? 'No matching tables' : 'No tables' }}
              </div>
            </template>
          </template>
        </template>
      </template>
    </div>

    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @close="menu = null" />
  </aside>
</template>

<script setup lang="ts">
/**
 * Database explorer: connections → schemas → tables/views.
 *
 * Expanding a connection connects to it. Right-click any node for more actions.
 */
import { reactive, ref, watch } from 'vue';
import { api } from '@/api';
import { schemaKey, useConnections } from '@/composables/useConnections';
import { useDatabaseTabs } from '@/composables/useDatabaseTabs';
import { useDialogs } from '@/composables/useDialogs';
import { useExportDialog } from '@/composables/useExportDialog';
import { useToasts } from '@/composables/useToasts';
import type { ConnectionConfig, TableInfo } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import ContextMenu from '../common/ContextMenu.vue';
import type { MenuItem } from '../common/types';
import { formatBytes, formatCompact, formatNumber } from '@/utils/format';
import EngineIcon from './EngineIcon.vue';
import { engineInfo } from './engines';

const emit = defineEmits<{
  (e: 'new-connection'): void;
  (e: 'edit-connection', connection: ConnectionConfig): void;
  (e: 'create-table', connectionId: string, schema: string): void;
}>();

const { connections, status, versions, schemas, tables, connect, disconnect, remove, loadSchemas, loadTables } =
  useConnections();
const dbTabs = useDatabaseTabs();
const dialogs = useDialogs();
const exportDialog = useExportDialog();
const toasts = useToasts();

const expanded = reactive(new Set<string>());
const loading = reactive(new Set<string>());
const filter = ref('');
const menu = ref<{ x: number; y: number; items: MenuItem[] } | null>(null);

const isOpen = (key: string) => expanded.has(key);

// Collapse a connection (and its schemas) whenever its session closes, e.g. after editing it.
watch(
  () => ({ ...status }),
  (current) => {
    for (const key of [...expanded]) {
      const id = key.split('::')[0];
      if (current[id] !== 'connected' && current[id] !== 'connecting') expanded.delete(key);
    }
  },
);
/** SQLite (and any single-schema database) lists its tables directly under the connection. */
const isFlat = (id: string) => (schemas[id]?.length ?? 0) === 1;

function connectionTooltip(conn: ConnectionConfig): string {
  const target = conn.type === 'sqlite' ? conn.filePath : `${conn.user ? `${conn.user}@` : ''}${conn.host}:${conn.port}`;
  const version = versions[conn.id] ? `\n${versions[conn.id]}` : '';
  return `${engineInfo(conn.type).label} — ${target ?? ''}${version}`;
}

/** Compact "rows · size" label, e.g. "≈1.2k · 48 KB". Empty when the engine reports neither. */
function tableMeta(table: TableInfo): string {
  const parts: string[] = [];
  if (table.rowCount !== null && table.rowCount !== undefined) {
    parts.push(`${table.rowCountExact ? '' : '≈'}${formatCompact(table.rowCount)}`);
  }
  if (table.sizeBytes !== null && table.sizeBytes !== undefined) parts.push(formatBytes(table.sizeBytes));
  return parts.join(' · ');
}

function tableTooltip(schema: string, table: TableInfo): string {
  const lines = [`${schema}.${table.name}${table.type === 'view' ? ' (view)' : ''}`];
  if (table.rowCount !== null && table.rowCount !== undefined) {
    lines.push(`${formatNumber(table.rowCount)} rows${table.rowCountExact ? '' : ' (estimate from table statistics)'}`);
  }
  if (table.sizeBytes !== null && table.sizeBytes !== undefined) {
    lines.push(`${formatBytes(table.sizeBytes)} on disk (table + indexes)`);
  }
  return lines.join('\n');
}

function visibleTables(id: string, schema: string): TableInfo[] {
  const list = tables[schemaKey(id, schema)] ?? [];
  const term = filter.value.trim().toLowerCase();
  return term ? list.filter((t) => t.name.toLowerCase().includes(term)) : list;
}

async function withLoading<T>(key: string, work: () => Promise<T>): Promise<T | undefined> {
  loading.add(key);
  try {
    return await work();
  } catch (error) {
    toasts.error(error);
    return undefined;
  } finally {
    loading.delete(key);
  }
}

/** Expands a connection, connecting first if needed. */
async function expandConnection(id: string): Promise<void> {
  expanded.add(id);
  if (status[id] !== 'connected') {
    try {
      await connect(id);
    } catch (error) {
      expanded.delete(id);
      toasts.error(error);
      return;
    }
  }
  const list = schemas[id] ?? [];
  if (list.length === 1) await refreshSchema(id, list[0]);
}

async function toggleConnection(conn: ConnectionConfig): Promise<void> {
  if (expanded.has(conn.id)) expanded.delete(conn.id);
  else await expandConnection(conn.id);
}

async function toggleSchema(id: string, schema: string): Promise<void> {
  const key = schemaKey(id, schema);
  if (expanded.has(key)) {
    expanded.delete(key);
    return;
  }
  expanded.add(key);
  if (!tables[key]) await refreshSchema(id, schema);
}

async function refreshSchema(id: string, schema: string): Promise<void> {
  await withLoading(schemaKey(id, schema), () => loadTables(id, schema));
}

async function refreshConnection(id: string): Promise<void> {
  const list = await withLoading(id, () => loadSchemas(id));
  if (!list) return;
  // Reload table lists that are currently visible.
  for (const schema of list) {
    if (list.length === 1 || expanded.has(schemaKey(id, schema)) || tables[schemaKey(id, schema)]) {
      await refreshSchema(id, schema);
    }
  }
}

function openTable(id: string, schema: string, table: string, type: 'table' | 'view'): void {
  dbTabs.openTable(id, schema, table, type);
}

function newSql(id: string, sql = ''): void {
  dbTabs.openSql(id, sql);
}

async function deleteConnection(conn: ConnectionConfig): Promise<void> {
  const ok = await dialogs.confirm({
    title: 'Delete connection',
    message: `Delete "${conn.name}"? The database itself is not touched.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await remove(conn.id);
    dbTabs.closeWhere((t) => t.connectionId === conn.id);
    expanded.delete(conn.id);
  } catch (error) {
    toasts.error(error);
  }
}

async function dropTable(id: string, schema: string, table: TableInfo): Promise<void> {
  const ok = await dialogs.confirm({
    title: `Drop ${table.type}`,
    message: `Permanently drop ${table.type} "${schema}.${table.name}"? This cannot be undone.`,
    confirmLabel: `Drop ${table.type}`,
    danger: true,
  });
  if (!ok) return;
  try {
    await api.db.dropTable(id, { schema, table: table.name }, table.type);
    dbTabs.closeWhere((t) => t.kind === 'table' && t.connectionId === id && t.schema === schema && t.table === table.name);
    toasts.success(`Dropped ${schema}.${table.name}`);
    await refreshSchema(id, schema);
  } catch (error) {
    toasts.error(error);
  }
}

function qualifiedName(conn: ConnectionConfig | undefined, schema: string, table: string): string {
  const q = conn?.type === 'mysql' ? (s: string) => `\`${s}\`` : (s: string) => `"${s}"`;
  return conn?.type === 'sqlite' ? q(table) : `${q(schema)}.${q(table)}`;
}

/* ------------------------------ Context menus ------------------------------ */

function showMenu(event: MouseEvent, items: MenuItem[]): void {
  menu.value = { x: event.clientX, y: event.clientY, items };
}

function openConnectionMenu(event: MouseEvent, conn: ConnectionConfig): void {
  const connected = status[conn.id] === 'connected';
  showMenu(event, [
    connected
      ? { label: 'Disconnect', icon: 'power', action: () => disconnectConnection(conn.id) }
      : { label: 'Connect', icon: 'plug', action: () => expandConnection(conn.id) },
    { label: 'New SQL editor', icon: 'terminal', action: () => newSql(conn.id) },
    { label: 'Refresh', icon: 'refresh', disabled: !connected, action: () => refreshConnection(conn.id) },
    { separator: true },
    { label: 'Edit connection…', icon: 'edit', action: () => emit('edit-connection', conn) },
    {
      label: 'Export…',
      icon: 'save',
      action: () => exportDialog.show({ collectionIds: [], ungroupedRequests: false, connectionIds: [conn.id], sshServerIds: [] }),
    },
    { label: 'Delete connection', icon: 'trash', danger: true, action: () => deleteConnection(conn) },
  ]);
}

function openSchemaMenu(event: MouseEvent, id: string, schema: string): void {
  showMenu(event, [
    { label: 'New table…', icon: 'plus', action: () => emit('create-table', id, schema) },
    { label: 'New SQL editor', icon: 'terminal', action: () => newSql(id) },
    { label: 'Refresh', icon: 'refresh', action: () => refreshSchema(id, schema) },
  ]);
}

function openTableMenu(event: MouseEvent, id: string, schema: string, table: TableInfo): void {
  const conn = connections.value.find((c) => c.id === id);
  const name = qualifiedName(conn, schema, table.name);
  showMenu(event, [
    { label: 'Open', icon: table.type === 'view' ? 'view' : 'table', action: () => openTable(id, schema, table.name, table.type) },
    { label: 'Query in SQL editor', icon: 'terminal', action: () => newSql(id, `SELECT *\nFROM ${name}\nLIMIT 100;`) },
    { label: 'Copy name', icon: 'copy', action: () => navigator.clipboard.writeText(name) },
    ...(isFlat(id) ? [{ label: 'New table…', icon: 'plus', action: () => emit('create-table', id, schema) }] : []),
    { separator: true },
    { label: `Drop ${table.type}…`, icon: 'trash', danger: true, action: () => dropTable(id, schema, table) },
  ]);
}

async function disconnectConnection(id: string): Promise<void> {
  try {
    await disconnect(id);
    expanded.delete(id);
    for (const key of [...expanded]) if (key.startsWith(`${id}::`)) expanded.delete(key);
  } catch (error) {
    toasts.error(error);
  }
}

defineExpose({ expandConnection, refreshSchema });
</script>

<style scoped>
.explorer {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--panel);
}
.explorer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 38px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--border);
}
.title {
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.filter {
  position: relative;
  padding: 8px;
}
.filter .input {
  padding-left: 28px;
}
.filter-icon {
  position: absolute;
  top: 14px;
  left: 17px;
  color: var(--text-faint);
}
.tree {
  flex: 1;
  overflow: auto;
  padding: 0 4px 12px;
}
.tree-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px 12px;
  color: var(--text-muted);
  text-align: center;
}
.tree-empty p {
  margin: 0;
}
.node {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding-right: 6px;
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
}
.node:hover {
  background: var(--panel-hover);
}
.depth-0 {
  padding-left: 4px;
  font-weight: 600;
}
.depth-1 {
  padding-left: 22px;
}
.depth-2 {
  padding-left: 40px;
}
.table-node.depth-1 {
  padding-left: 26px;
}
.table-node.depth-2 {
  padding-left: 44px;
}
.chevron {
  color: var(--text-faint);
}
.table-meta {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  color: var(--text-faint);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
}
.schema-icon {
  color: var(--warning);
  opacity: 0.85;
}
.table-icon {
  color: var(--text-muted);
}
.table-icon.view {
  color: #a78bfa;
}
.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.color-bar {
  width: 3px;
  height: 14px;
  border-radius: 2px;
}
.count {
  color: var(--text-faint);
  font-size: var(--text-xs);
}
.status-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: transparent;
}
.status-dot.connected {
  background: var(--success);
  box-shadow: 0 0 6px rgba(52, 211, 153, 0.6);
}
.status-dot.error {
  background: var(--danger);
}
.spinner.small {
  width: 12px;
  height: 12px;
  border-width: 2px;
}
.node-actions {
  display: none;
  align-items: center;
  margin-left: 2px;
}
.node:hover .node-actions {
  display: flex;
}
.node:hover .status-dot,
.node:hover .count {
  display: none;
}
.placeholder {
  color: var(--text-faint);
  font-style: italic;
  cursor: default;
}
.placeholder:hover {
  background: none;
}
</style>
