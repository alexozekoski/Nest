<template>
  <BaseModal title="Create table" :width="760" @close="emit('close')">
    <div class="form">
      <div class="row">
        <div class="field grow">
          <label for="new-table-name">Table name</label>
          <input id="new-table-name" ref="nameInput" v-model="name" class="input" placeholder="customers" />
        </div>
        <div class="field">
          <span class="field-label">Schema</span>
          <div class="schema mono">{{ schema }}</div>
        </div>
      </div>

      <div class="columns">
        <div class="columns-head">
          <span>Name</span><span>Type</span><span>Null</span><span>PK</span><span>Default</span><span />
        </div>
        <div v-for="(column, index) in columns" :key="column.id" class="column-row">
          <input v-model="column.name" class="input input-sm" placeholder="column_name" />
          <input v-model="column.type" class="input input-sm mono" :list="listId" placeholder="type" />
          <input v-model="column.nullable" type="checkbox" title="Nullable" :disabled="column.primaryKey" />
          <input v-model="column.primaryKey" type="checkbox" title="Primary key" @change="onPrimaryKeyChange(column)" />
          <input v-model="column.defaultValue" class="input input-sm mono" placeholder="—" />
          <button class="btn btn-ghost btn-icon btn-sm" title="Remove column" :disabled="columns.length === 1" @click="columns.splice(index, 1)">
            <AppIcon name="x" :size="13" />
          </button>
        </div>
        <datalist :id="listId">
          <option v-for="type in engine.types" :key="type" :value="type" />
        </datalist>
        <button class="btn btn-ghost btn-sm add" @click="addColumn"><AppIcon name="plus" :size="14" />Add column</button>
      </div>
      <p class="field-hint">Types and defaults are raw SQL for {{ engine.label }}, e.g. <code>{{ engine.types[0] }}</code> or <code>'pending'</code>.</p>
    </div>

    <template #footer>
      <button class="btn" @click="emit('close')">Cancel</button>
      <button class="btn btn-primary" :disabled="busy" @click="create"><AppIcon name="check" />Create table</button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
/** Dialog to create a table with any number of columns and an optional primary key. */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import { useConnections } from '@/composables/useConnections';
import { useToasts } from '@/composables/useToasts';
import type { ColumnDefinition } from '@/shared/types';
import { createId } from '@/utils/id';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';
import { engineInfo } from './engines';

const props = defineProps<{ connectionId: string; schema: string }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'created', table: string): void;
}>();

const { getConnection } = useConnections();
const toasts = useToasts();
const engine = computed(() => engineInfo(getConnection(props.connectionId)?.type ?? 'postgres'));
const listId = `create-table-types-${createId()}`;

interface DraftColumn extends ColumnDefinition {
  id: string;
}

const name = ref('');
const busy = ref(false);
const nameInput = ref<HTMLInputElement | null>(null);

/** A sensible first column for each engine. */
function idColumn(): DraftColumn {
  const type = { postgres: 'serial', mysql: 'INT AUTO_INCREMENT', sqlite: 'INTEGER' }[
    getConnection(props.connectionId)?.type ?? 'postgres'
  ];
  return { id: createId(), name: 'id', type, nullable: false, primaryKey: true, defaultValue: '' };
}

const columns = reactive<DraftColumn[]>([idColumn()]);

function addColumn(): void {
  columns.push({ id: createId(), name: '', type: '', nullable: true, primaryKey: false, defaultValue: '' });
}

function onPrimaryKeyChange(column: DraftColumn): void {
  if (column.primaryKey) column.nullable = false;
}

async function create(): Promise<void> {
  const table = name.value.trim();
  const definitions = columns
    .filter((c) => c.name.trim())
    .map<ColumnDefinition>((c) => ({
      name: c.name.trim(),
      type: c.type.trim(),
      nullable: c.nullable && !c.primaryKey,
      primaryKey: c.primaryKey,
      defaultValue: c.defaultValue?.trim() || undefined,
    }));

  if (!table) return toasts.info('Enter a table name.');
  if (!definitions.length) return toasts.info('Add at least one column.');

  busy.value = true;
  try {
    await api.db.createTable(props.connectionId, { schema: props.schema, table }, definitions);
    toasts.success(`Table "${table}" created`);
    emit('created', table);
    emit('close');
  } catch (error) {
    toasts.error(error);
  } finally {
    busy.value = false;
  }
}

onMounted(() => nameInput.value?.focus());
</script>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.row {
  display: flex;
  gap: 12px;
}
.grow {
  flex: 1;
}
.schema {
  display: flex;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius);
  color: var(--text-muted);
}
.columns {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.columns-head,
.column-row {
  display: grid;
  grid-template-columns: 1.2fr 1.2fr 40px 40px 1fr 28px;
  align-items: center;
  gap: 8px;
}
.columns-head {
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.column-row input[type='checkbox'] {
  justify-self: center;
  width: 15px;
  height: 15px;
  accent-color: var(--accent-strong);
}
.add {
  align-self: flex-start;
}
code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--panel-hover);
  font-family: var(--font-mono);
}
</style>
