<template>
  <div class="kv-editor">
    <div class="kv-toolbar">
      <span class="faint">{{ title }}</span>
      <span class="spacer" />
      <button class="btn btn-ghost btn-sm" :title="bulk ? 'Back to the table' : 'Edit as text (key: value per line)'" @click="toggleBulk">
        <AppIcon :name="bulk ? 'table' : 'code'" :size="13" />{{ bulk ? 'Key-value edit' : 'Bulk edit' }}
      </button>
    </div>

    <textarea
      v-if="bulk"
      v-model="bulkText"
      class="textarea mono bulk"
      spellcheck="false"
      placeholder="key: value&#10;// disabled-key: value"
      @blur="applyBulk"
    />

    <table v-else class="kv-table">
      <thead>
        <tr>
          <th class="check" />
          <th>{{ keyLabel }}</th>
          <th>Value</th>
          <th class="actions" />
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, index) in rows" :key="row.id" :class="{ ghost: row.ghost, disabled: !row.enabled && !row.ghost }">
          <td class="check">
            <input
              v-if="!row.ghost"
              type="checkbox"
              :checked="row.enabled"
              title="Enabled"
              @change="update(index, { enabled: inputChecked($event) })"
            />
          </td>
          <td>
            <input
              class="cell mono"
              :value="row.key"
              :placeholder="row.ghost ? `Add ${keyLabel.toLowerCase()}` : keyLabel"
              :list="suggestionsId"
              spellcheck="false"
              @input="update(index, { key: inputValue($event) })"
            />
          </td>
          <td>
            <input
              class="cell mono"
              :value="row.value"
              placeholder="Value"
              spellcheck="false"
              @input="update(index, { value: inputValue($event) })"
            />
          </td>
          <td class="actions">
            <button v-if="!row.ghost" class="btn btn-ghost btn-icon btn-sm" title="Remove" @click="remove(index)">
              <AppIcon name="trash" :size="13" />
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <datalist v-if="keySuggestions.length" :id="suggestionsId">
      <option v-for="suggestion in keySuggestions" :key="suggestion" :value="suggestion" />
    </datalist>
  </div>
</template>

<script setup lang="ts">
/**
 * Postman-style key/value table (query params, headers, form fields).
 *
 * The last row is a "ghost" row: typing in it creates a new entry. The ghost row keeps
 * its DOM element when it becomes real (same `key`), so focus is never lost while typing.
 * A bulk mode edits everything as `key: value` lines.
 */
import { computed, ref } from 'vue';
import type { KeyValuePair } from '@/shared/types';
import { inputChecked, inputValue } from '@/utils/dom';
import { createId } from '@/utils/id';
import AppIcon from '../common/AppIcon.vue';

const props = withDefaults(
  defineProps<{
    modelValue: KeyValuePair[];
    title?: string;
    keyLabel?: string;
    keySuggestions?: string[];
  }>(),
  { title: '', keyLabel: 'Key', keySuggestions: () => [] },
);
const emit = defineEmits<{ (e: 'update:modelValue', value: KeyValuePair[]): void }>();

const ghostId = ref(createId());
const suggestionsId = `kv-suggestions-${createId()}`;
const bulk = ref(false);
const bulkText = ref('');

type Row = KeyValuePair & { ghost?: boolean };
const rows = computed<Row[]>(() => [
  ...props.modelValue,
  { id: ghostId.value, key: '', value: '', enabled: true, ghost: true },
]);

function update(index: number, patch: Partial<KeyValuePair>): void {
  const next = props.modelValue.map((pair) => ({ ...pair }));
  if (index >= next.length) {
    // Typing in the ghost row: it becomes a real row with the same id.
    next.push({ id: ghostId.value, key: '', value: '', enabled: true, ...patch });
    ghostId.value = createId();
  } else {
    next[index] = { ...next[index], ...patch };
  }
  emit('update:modelValue', next);
}

function remove(index: number): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((_, i) => i !== index),
  );
}

function toggleBulk(): void {
  if (bulk.value) {
    applyBulk();
    bulk.value = false;
  } else {
    bulkText.value = props.modelValue
      .filter((p) => p.key || p.value)
      .map((p) => `${p.enabled ? '' : '// '}${p.key}: ${p.value}`)
      .join('\n');
    bulk.value = true;
  }
}

/** Parses `key: value` lines; lines starting with `//` become disabled entries. */
function applyBulk(): void {
  const parsed: KeyValuePair[] = bulkText.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const enabled = !line.startsWith('//');
      const content = enabled ? line : line.replace(/^\/\/\s*/, '');
      const colon = content.indexOf(':');
      const key = (colon >= 0 ? content.slice(0, colon) : content).trim();
      const value = colon >= 0 ? content.slice(colon + 1).trim() : '';
      return { id: createId(), key, value, enabled };
    });
  emit('update:modelValue', parsed);
}
</script>

<style scoped>
.kv-editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.kv-toolbar {
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 8px 0 12px;
  font-size: var(--text-sm);
}
.kv-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
.kv-table th {
  height: 28px;
  padding: 0 8px;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-align: left;
  text-transform: uppercase;
}
.kv-table td {
  height: 32px;
  padding: 0;
  border-bottom: 1px solid var(--border);
}
.kv-table td + td,
.kv-table th + th {
  border-left: 1px solid var(--border);
}
.check {
  width: 36px;
  text-align: center;
}
.check input {
  width: 14px;
  height: 14px;
  accent-color: var(--accent-strong);
}
.actions {
  width: 40px;
  text-align: center;
}
.cell {
  width: 100%;
  height: 31px;
  padding: 0 10px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  user-select: text;
}
.cell:focus {
  background: var(--bg-sunken);
  box-shadow: inset 0 -2px 0 var(--accent);
}
.cell::placeholder {
  color: var(--text-faint);
}
tr.disabled .cell {
  color: var(--text-faint);
  text-decoration: line-through;
}
tr.ghost .cell::placeholder {
  font-style: italic;
}
.bulk {
  flex: 1;
  min-height: 160px;
  margin: 0 10px 10px;
  width: auto;
  resize: none;
}
</style>
