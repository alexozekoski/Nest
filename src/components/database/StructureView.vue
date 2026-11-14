<template>
  <div class="structure">
    <div class="toolbar">
      <button class="btn btn-ghost btn-sm" :disabled="loading" @click="load"><AppIcon name="refresh" :size="14" />Refresh</button>
      <template v-if="!readonly">
        <div class="toolbar-divider" />
        <button class="btn btn-ghost btn-sm" :disabled="adding" @click="startAdd"><AppIcon name="plus" :size="14" />Add column</button>
      </template>
      <span class="spacer" />
      <span class="faint hint">Need to change a column type? Use the SQL editor (ALTER TABLE …).</span>
    </div>

    <div v-if="error" class="error-box">{{ error }}</div>

    <div v-else class="grid-wrap">
      <table class="grid structure-grid">
        <thead>
          <tr>
            <th class="rownum">#</th>
            <th>Name</th>
            <th>Type</th>
            <th>Nullable</th>
            <th>Default</th>
            <th>Key</th>
            <th>Extra</th>
            <th v-if="!readonly" class="actions-col" />
          </tr>
        </thead>
        <tbody>
          <tr v-if="adding" class="add-row">
            <td class="rownum">+</td>
            <td><input ref="nameInput" v-model="draft.name" class="input input-sm" placeholder="column_name" @keydown.enter="addColumn" /></td>
            <td>
              <input v-model="draft.type" class="input input-sm mono" :list="listId" placeholder="type" @keydown.enter="addColumn" />
              <datalist :id="listId">
                <option v-for="type in typeSuggestions" :key="type" :value="type" />
              </datalist>
            </td>
            <td><label class="checkbox"><input v-model="draft.nullable" type="checkbox" />NULL</label></td>
            <td><input v-model="draft.defaultValue" class="input input-sm mono" placeholder="e.g. 0 or 'text'" @keydown.enter="addColumn" /></td>
            <td />
            <td />
            <td class="actions-col">
              <button class="btn btn-sm btn-primary" :disabled="busy" @click="addColumn">Add</button>
              <button class="btn btn-sm btn-ghost" @click="adding = false">Cancel</button>
            </td>
          </tr>
          <tr v-for="(column, index) in columns" :key="column.name">
            <td class="rownum">{{ index + 1 }}</td>
            <td class="name">{{ column.name }}</td>
            <td class="type">{{ column.type }}</td>
            <td :class="column.nullable ? 'yes' : 'no'">{{ column.nullable ? 'YES' : 'NO' }}</td>
            <td :class="{ 'cell-null': column.defaultValue === null }">{{ column.defaultValue ?? 'NULL' }}</td>
            <td><span v-if="column.primaryKey" class="pk"><AppIcon name="key" :size="12" />PRIMARY</span></td>
            <td class="faint">{{ column.extra ?? '' }}</td>
            <td v-if="!readonly" class="actions-col">
              <button class="btn btn-ghost btn-icon btn-sm" title="Rename column" @click="renameColumn(column.name)">
                <AppIcon name="edit" :size="13" />
              </button>
              <button class="btn btn-ghost btn-icon btn-sm danger" title="Drop column" @click="dropColumn(column.name)">
                <AppIcon name="trash" :size="13" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Columns of a table with actions to add, rename and drop columns.
 */
import { computed, nextTick, reactive, ref } from 'vue';
import { api } from '@/api';
import { useConnections } from '@/composables/useConnections';
import { useDialogs } from '@/composables/useDialogs';
import { useToasts } from '@/composables/useToasts';
import type { ColumnInfo } from '@/shared/types';
import { createId } from '@/utils/id';
import AppIcon from '../common/AppIcon.vue';
import { engineInfo } from './engines';

const props = defineProps<{
  connectionId: string;
  schema: string;
  table: string;
  readonly?: boolean;
}>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const { getConnection, ensureConnected } = useConnections();
const dialogs = useDialogs();
const toasts = useToasts();

const columns = ref<ColumnInfo[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const adding = ref(false);
const nameInput = ref<HTMLInputElement | null>(null);
const draft = reactive({ name: '', type: '', nullable: true, defaultValue: '' });
/** Unique per instance: several structure tabs can be open at once. */
const listId = `column-types-${createId()}`;

const typeSuggestions = computed(() => engineInfo(getConnection(props.connectionId)?.type ?? 'postgres').types);
const tableRef = () => ({ schema: props.schema, table: props.table });

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    await ensureConnected(props.connectionId);
    columns.value = await api.db.columns(props.connectionId, tableRef());
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function startAdd(): Promise<void> {
  Object.assign(draft, { name: '', type: '', nullable: true, defaultValue: '' });
  adding.value = true;
  await nextTick();
  nameInput.value?.focus();
}

/** Runs a structure change, then reloads columns and notifies the data grid. */
async function mutate(work: () => Promise<void>, message: string): Promise<boolean> {
  busy.value = true;
  try {
    await work();
    toasts.success(message);
    await load();
    emit('changed');
    return true;
  } catch (err) {
    toasts.error(err);
    return false;
  } finally {
    busy.value = false;
  }
}

async function addColumn(): Promise<void> {
  if (!draft.name.trim() || !draft.type.trim()) {
    toasts.info('A new column needs a name and a type.');
    return;
  }
  const ok = await mutate(
    () =>
      api.db.addColumn(props.connectionId, tableRef(), {
        name: draft.name.trim(),
        type: draft.type.trim(),
        nullable: draft.nullable,
        defaultValue: draft.defaultValue.trim() || undefined,
      }),
    `Column "${draft.name.trim()}" added`,
  );
  if (ok) adding.value = false;
}

async function renameColumn(name: string): Promise<void> {
  const next = await dialogs.prompt({ title: 'Rename column', label: 'New name', value: name, confirmLabel: 'Rename' });
  if (!next || next === name) return;
  await mutate(() => api.db.renameColumn(props.connectionId, tableRef(), name, next), `Renamed "${name}" to "${next}"`);
}

async function dropColumn(name: string): Promise<void> {
  const ok = await dialogs.confirm({
    title: 'Drop column',
    message: `Drop column "${name}" from ${props.table}? Its data will be lost.`,
    confirmLabel: 'Drop column',
    danger: true,
  });
  if (!ok) return;
  await mutate(() => api.db.dropColumn(props.connectionId, tableRef(), name), `Dropped column "${name}"`);
}

defineExpose({ reload: load });
void load();
</script>

<style scoped>
.structure {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.hint {
  font-size: var(--text-sm);
}
.structure-grid td {
  height: 32px;
}
.name {
  font-weight: 600;
}
.type {
  color: #c4b5fd;
}
.yes {
  color: var(--text-muted);
}
.no {
  color: var(--warning);
}
.pk {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--warning);
  font-size: var(--text-xs);
  font-weight: 700;
}
.actions-col {
  width: 1%;
  text-align: right;
}
.danger:hover {
  color: var(--danger);
}
.add-row td {
  padding: 0 4px;
  background: var(--accent-soft);
  overflow: visible;
}
.add-row .actions-col {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 36px;
  padding-right: 8px;
}
.add-row .checkbox {
  padding: 0 6px;
  font-size: var(--text-sm);
}
</style>
