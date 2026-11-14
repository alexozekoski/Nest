<template>
  <div class="sql-tab">
    <div class="toolbar">
      <button class="btn btn-primary btn-sm" :disabled="running" title="Run (Ctrl+Enter). Runs the selection if there is one." @click="run">
        <span v-if="running" class="spinner small" />
        <AppIcon v-else name="play" :size="13" />
        Run
      </button>
      <button class="btn btn-ghost btn-sm" :disabled="!tab.sql" @click="tab.sql = ''"><AppIcon name="x" :size="14" />Clear</button>
      <div class="toolbar-divider" />
      <span class="target">
        <EngineIcon v-if="connection" :type="connection.type" :custom-logo="connection.logo" :size="14" />
        <span>{{ connection?.name ?? 'Unknown connection' }}</span>
        <span v-if="status[tab.connectionId] !== 'connected'" class="faint">(will connect on run)</span>
      </span>
      <span class="spacer" />
      <span class="faint kbd-hint">Ctrl+Enter to run · select text to run part of it · Ctrl+Space for suggestions</span>
    </div>

    <SplitPane direction="vertical" storage-key="sql-editor" :initial="260" :min="80" :min-second="120">
      <template #first>
        <CodeEditor
          ref="editor"
          v-model="tab.sql"
          language="sql"
          :completer="completer"
          placeholder="-- Write SQL here. Example:&#10;SELECT * FROM my_table LIMIT 100;&#10;Suggestions appear as you type (Ctrl+Space to show them)."
          @run="run"
        />
      </template>
      <template #second>
        <div class="results">
          <div v-if="error" class="error-box">{{ error }}</div>
          <template v-else-if="results.length">
            <div class="result-tabs">
              <button
                v-for="(result, index) in results"
                :key="index"
                class="result-tab"
                :class="{ active: index === activeResult }"
                @click="activeResult = index"
              >
                <span class="command">{{ result.command }}</span>
                <span class="faint">{{ summary(result) }}</span>
              </button>
              <span class="spacer" />
              <span class="faint time">{{ formatDuration(totalDuration) }}</span>
            </div>
            <template v-if="current">
              <div v-if="current.truncated" class="truncated">
                <AppIcon name="alert" :size="13" /> Showing the first {{ formatNumber(current.rows.length) }} rows. Add a LIMIT to see specific rows.
              </div>
              <ResultGrid v-if="current.columns.length" :columns="current.columns" :rows="current.rows" />
              <div v-else class="message">
                <AppIcon name="check" :size="18" />
                <span>
                  {{ current.command }} completed<template v-if="current.affectedRows !== null">
                    — {{ formatNumber(current.affectedRows) }} row(s) affected</template
                  >.
                </span>
              </div>
            </template>
          </template>
          <div v-else-if="running" class="placeholder"><span class="spinner" /> Running…</div>
          <div v-else class="placeholder faint">Results will appear here.</div>
        </div>
      </template>
    </SplitPane>
  </div>
</template>

<script setup lang="ts">
/** Free SQL editor bound to one connection, with one result tab per statement. */
import { computed, onBeforeUnmount, ref } from 'vue';
import { api } from '@/api';
import { registerDbTab } from '@/bridge/registry';
import { useConnections } from '@/composables/useConnections';
import { useSqlCompletion } from '@/composables/useSqlCompletion';
import type { SqlTabState } from '@/composables/useDatabaseTabs';
import type { QueryResult } from '@/shared/types';
import { formatDuration, formatNumber } from '@/utils/format';
import AppIcon from '../common/AppIcon.vue';
import CodeEditor from '../common/CodeEditor.vue';
import SplitPane from '../common/SplitPane.vue';
import EngineIcon from './EngineIcon.vue';
import ResultGrid from './ResultGrid.vue';

const props = defineProps<{ tab: SqlTabState }>();

const { getConnection, status, ensureConnected } = useConnections();
const editor = ref<InstanceType<typeof CodeEditor> | null>(null);
const running = ref(false);
const error = ref<string | null>(null);
const results = ref<QueryResult[]>([]);
const activeResult = ref(0);

const connection = computed(() => getConnection(props.tab.connectionId));
const { completer, refresh: refreshCompletion } = useSqlCompletion(() => props.tab.connectionId);
const current = computed(() => results.value[activeResult.value]);
const totalDuration = computed(() => {
  // Server engines report the batch total on every result; SQLite reports each statement.
  if (connection.value?.type === 'sqlite') return results.value.reduce((sum, r) => sum + r.durationMs, 0);
  return results.value[0]?.durationMs ?? 0;
});

// The assistant bridge can read what this tab shows (db.tabs.get).
onBeforeUnmount(
  registerDbTab(props.tab.id, (maxRows) => ({
    sql: props.tab.sql,
    running: running.value,
    error: error.value,
    results: results.value.map((result, index) => ({
      command: result.command,
      columns: result.columns,
      rows: result.rows.slice(0, maxRows),
      rowCount: result.rows.length,
      rowsShown: Math.min(result.rows.length, maxRows),
      truncated: result.truncated,
      affectedRows: result.affectedRows,
      durationMs: result.durationMs,
      selected: index === activeResult.value,
    })),
  })),
);

function summary(result: QueryResult): string {
  if (result.columns.length) return `${formatNumber(result.rows.length)}${result.truncated ? '+' : ''} rows`;
  if (result.affectedRows !== null) return `${formatNumber(result.affectedRows)} affected`;
  return 'done';
}

async function run(): Promise<void> {
  if (running.value) return;
  const selection = editor.value?.getSelectedText().trim() ?? '';
  const sql = selection || props.tab.sql.trim();
  if (!sql) return;

  running.value = true;
  error.value = null;
  try {
    await ensureConnected(props.tab.connectionId);
    const list = await api.db.query(props.tab.connectionId, sql);
    results.value = list;
    // Show the last result that returned rows, which is usually what the user wants.
    const lastWithRows = list.map((r) => r.columns.length > 0).lastIndexOf(true);
    activeResult.value = lastWithRows >= 0 ? lastWithRows : Math.max(0, list.length - 1);
    // Tables or columns may have changed: refresh what the suggestions (and the explorer) know.
    if (/\b(CREATE|ALTER|DROP|RENAME|TRUNCATE)\b/i.test(sql)) void refreshCompletion();
  } catch (err) {
    results.value = [];
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    running.value = false;
  }
}
</script>

<style scoped>
.sql-tab {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.target {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
}
.kbd-hint {
  font-size: var(--text-xs);
}
.results {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--bg);
}
.result-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  overflow-x: auto;
}
.result-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  font-size: var(--text-sm);
  cursor: pointer;
  white-space: nowrap;
}
.result-tab.active {
  border-color: var(--border-strong);
  background: var(--panel-raised);
  color: var(--text);
}
.command {
  font-family: var(--font-mono);
  font-weight: 700;
}
.time {
  font-size: var(--text-sm);
}
.truncated {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: rgba(251, 191, 36, 0.1);
  color: var(--warning);
  font-size: var(--text-sm);
}
.message {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 16px;
  color: var(--success);
}
.message span {
  color: var(--text);
}
.placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex: 1;
}
.spinner.small {
  width: 12px;
  height: 12px;
}
</style>
