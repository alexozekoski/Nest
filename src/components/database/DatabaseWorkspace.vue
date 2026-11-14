<template>
  <div class="db-workspace">
    <SplitPane storage-key="db-sidebar" :initial="290" :min="210" :min-second="420">
      <template #first>
        <ConnectionTree
          ref="tree"
          @new-connection="openConnectionDialog(null)"
          @edit-connection="openConnectionDialog"
          @create-table="openCreateTable"
        />
      </template>

      <template #second>
        <div class="main">
          <TabBar v-if="tabs.length" :tabs="tabItems" :active-id="activeId" @select="selectTab" @close="closeTab">
            <template #actions>
              <button
                class="btn btn-ghost btn-icon btn-sm"
                title="New SQL editor for the current connection"
                :disabled="!activeTab"
                @click="activeTab && openSql(activeTab.connectionId)"
              >
                <AppIcon name="terminal" :size="14" />
              </button>
            </template>
          </TabBar>

          <div class="tab-content">
            <template v-for="tab in tabs" :key="tab.id">
              <TableTab
                v-if="tab.kind === 'table'"
                v-show="tab.id === activeId"
                :ref="(el) => setTableTabRef(tab.id, el)"
                :tab="tab"
                @dirty="dirtyTabs[tab.id] = $event"
              />
              <SqlEditorTab v-else v-show="tab.id === activeId" :tab="tab" />
            </template>

            <EmptyState
              v-if="!tabs.length"
              show-logo
              title="Database workspace"
              :description="
                connections.length
                  ? 'Expand a connection on the left and open a table, or start a SQL editor.'
                  : 'Connect to SQLite, PostgreSQL or MySQL to browse tables, edit rows and run SQL.'
              "
            >
              <button class="btn btn-primary" @click="openConnectionDialog(null)"><AppIcon name="plus" />New connection</button>
            </EmptyState>
          </div>
        </div>
      </template>
    </SplitPane>

    <ConnectionDialog
      v-if="connectionDialog.open"
      :connection="connectionDialog.connection"
      @close="connectionDialog.open = false"
      @saved="onConnectionSaved"
    />
    <CreateTableDialog
      v-if="createTableTarget"
      :connection-id="createTableTarget.connectionId"
      :schema="createTableTarget.schema"
      @close="createTableTarget = null"
      @created="onTableCreated"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * Database workspace (DBeaver-like): explorer on the left, tabs with tables and SQL
 * editors on the right.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useConnections } from '@/composables/useConnections';
import { useDatabaseTabs } from '@/composables/useDatabaseTabs';
import { useDialogs } from '@/composables/useDialogs';
import { useToasts } from '@/composables/useToasts';
import type { ConnectionConfig } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import EmptyState from '../common/EmptyState.vue';
import SplitPane from '../common/SplitPane.vue';
import TabBar from '../common/TabBar.vue';
import type { TabItem } from '../common/types';
import ConnectionDialog from './ConnectionDialog.vue';
import ConnectionTree from './ConnectionTree.vue';
import CreateTableDialog from './CreateTableDialog.vue';
import SqlEditorTab from './SqlEditorTab.vue';
import TableTab from './TableTab.vue';

const props = defineProps<{ active: boolean }>();

const { connections, getConnection, load } = useConnections();
const { tabs, activeId, activeTab, openSql, openTable, close } = useDatabaseTabs();
const dialogs = useDialogs();
const toasts = useToasts();

const tree = ref<InstanceType<typeof ConnectionTree> | null>(null);
const connectionDialog = reactive<{ open: boolean; connection: ConnectionConfig | null }>({ open: false, connection: null });
const createTableTarget = ref<{ connectionId: string; schema: string } | null>(null);
/** Table tabs with unsaved grid edits. */
const dirtyTabs = reactive<Record<string, boolean>>({});

/** Table tab instances, used by the Ctrl+S shortcut. */
const tableTabs = new Map<string, InstanceType<typeof TableTab>>();
function setTableTabRef(id: string, el: unknown): void {
  if (el) tableTabs.set(id, el as InstanceType<typeof TableTab>);
  else tableTabs.delete(id);
}

/** Ctrl+S saves the grid of the active table tab, wherever the focus is in this workspace. */
function onKeydown(event: KeyboardEvent): void {
  if (!props.active || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
  const tab = activeTab.value;
  if (tab?.kind !== 'table') return;
  event.preventDefault();
  void tableTabs.get(tab.id)?.save();
}

const tabItems = computed<TabItem[]>(() =>
  tabs.value.map((tab) => {
    const connection = getConnection(tab.connectionId);
    if (tab.kind === 'table') {
      return {
        id: tab.id,
        title: tab.table,
        tooltip: `${connection?.name ?? ''} · ${tab.schema}.${tab.table}`,
        icon: tab.tableType === 'view' ? 'view' : 'table',
        color: connection?.color,
        dirty: Boolean(dirtyTabs[tab.id]),
      };
    }
    return {
      id: tab.id,
      title: tab.title,
      tooltip: `SQL editor · ${connection?.name ?? ''}`,
      icon: 'terminal',
      color: connection?.color,
    };
  }),
);

function selectTab(id: string): void {
  activeId.value = id;
}

function openConnectionDialog(connection: ConnectionConfig | null): void {
  connectionDialog.connection = connection;
  connectionDialog.open = true;
}

async function onConnectionSaved(connection: ConnectionConfig, isNew: boolean): Promise<void> {
  toasts.success(isNew ? `Connection "${connection.name}" created` : `Connection "${connection.name}" saved`);
  if (isNew) await tree.value?.expandConnection(connection.id);
}

function openCreateTable(connectionId: string, schema: string): void {
  createTableTarget.value = { connectionId, schema };
}

async function onTableCreated(table: string): Promise<void> {
  const target = createTableTarget.value;
  if (!target) return;
  await tree.value?.refreshSchema(target.connectionId, target.schema);
  openTable(target.connectionId, target.schema, table, 'table');
}

async function closeTab(id: string): Promise<void> {
  if (dirtyTabs[id]) {
    const ok = await dialogs.confirm({
      title: 'Close tab?',
      message: 'This table has unsaved changes. Close it and discard them?',
      confirmLabel: 'Discard and close',
      danger: true,
    });
    if (!ok) return;
  }
  delete dirtyTabs[id];
  close(id);
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown);
  try {
    await load();
  } catch (error) {
    toasts.error(error);
  }
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<style scoped>
.db-workspace {
  display: flex;
  min-height: 0;
}
.main {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
}
.tab-content {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.tab-content > * {
  flex: 1;
  min-height: 0;
}
</style>
