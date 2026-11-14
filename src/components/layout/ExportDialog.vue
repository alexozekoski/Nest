<template>
  <BaseModal title="Export" :width="560" @close="emit('close')">
    <form class="export" @submit.prevent="submit">
      <p class="muted intro">
        Saves the chosen items to an encrypted <code>.nest</code> file (passwords, tokens and SSH private keys included) that
        Nest on another computer can import.
      </p>

      <div v-if="!items" class="loading"><span class="spinner" /> Loading…</div>
      <template v-else>
        <section v-for="section in sections" :key="section.area" class="section">
          <label class="section-head">
            <input
              type="checkbox"
              :checked="section.items.length > 0 && selected[section.area].length === section.items.length"
              :indeterminate="selected[section.area].length > 0 && selected[section.area].length < section.items.length"
              :disabled="!section.items.length"
              @change="toggleAll(section.area, ($event.target as HTMLInputElement).checked)"
            />
            <AppIcon :name="section.icon" :size="15" class="section-icon" />
            <strong>{{ section.title }}</strong>
            <span class="faint count">{{ selected[section.area].length }} of {{ section.items.length }}</span>
            <span v-if="section.note" class="faint note">{{ section.note }}</span>
          </label>
          <ul v-if="section.items.length" class="items">
            <li v-for="item in section.items" :key="item.id">
              <label class="item">
                <input v-model="selected[section.area]" type="checkbox" :value="item.id" />
                <span class="name">{{ item.name }}</span>
                <span class="faint detail">{{ item.detail }}</span>
              </label>
            </li>
          </ul>
          <p v-else class="faint empty">Nothing to export.</p>
        </section>
      </template>

      <label class="option">
        <input v-model="usePassword" type="checkbox" @change="onPasswordToggle" />
        <span class="option-text">
          <strong>Protect with my own password</strong>
          <span class="faint">Optional. Without it, any copy of Nest can import the file.</span>
        </span>
      </label>
      <template v-if="usePassword">
        <label class="field">
          <span>Password</span>
          <input ref="passwordInput" v-model="password" class="input" type="password" autocomplete="new-password" />
        </label>
        <label class="field">
          <span>Repeat the password</span>
          <input v-model="confirmation" class="input" type="password" autocomplete="new-password" />
        </label>
      </template>
      <p class="faint hint" :class="{ warn: Boolean(problem) && showProblem }">
        {{ problem && showProblem ? problem : summary }}
      </p>

      <div v-if="error" class="error-box">{{ error }}</div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
        <button type="submit" class="btn btn-primary" :disabled="Boolean(problem) || busy || !items">
          <span v-if="busy" class="spinner small" />Export…
        </button>
      </div>
    </form>
  </BaseModal>
</template>

<script setup lang="ts">
/**
 * Exports chosen HTTP collections, database connections and SSH servers (private keys included)
 * to an encrypted .nest file: with Nest's built-in key, or with an optional password of the
 * user's own. Opened from the header (everything selected) or from the context menu of a
 * collection, connection or server (only that item selected).
 */
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import { useToasts } from '@/composables/useToasts';
import type { TransferItems, TransferSelection } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';
import { engineInfo } from '../database/engines';

type Area = 'http' | 'database' | 'ssh';

const props = defineProps<{ preset?: Partial<TransferSelection> | null }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const toasts = useToasts();

const MIN_LENGTH = 8;
/** Pseudo-item for the requests that are not in a collection. */
const UNGROUPED = '__ungrouped__';

const items = ref<TransferItems | null>(null);
const selected = reactive<Record<Area, string[]>>({ http: [], database: [], ssh: [] });
const usePassword = ref(false);
const password = ref('');
const confirmation = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const passwordInput = ref<HTMLInputElement | null>(null);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const sections = computed(() => {
  const list = items.value;
  if (!list) return [];
  return [
    {
      area: 'http' as const,
      title: 'HTTP collections',
      icon: 'globe',
      note: '',
      items: [
        ...list.collections.map((c) => ({ id: c.id, name: c.name, detail: plural(c.requests, 'request') })),
        ...(list.ungroupedRequests
          ? [{ id: UNGROUPED, name: 'Requests without a collection', detail: plural(list.ungroupedRequests, 'request') }]
          : []),
      ],
    },
    {
      area: 'database' as const,
      title: 'Database connections',
      icon: 'database',
      note: '',
      items: list.connections.map((c) => ({ id: c.id, name: c.name, detail: engineInfo(c.type).label })),
    },
    {
      area: 'ssh' as const,
      title: 'SSH servers',
      icon: 'terminal',
      note: 'with passwords, private keys, host keys and saved commands',
      items: list.sshServers.map((s) => ({ id: s.id, name: s.name, detail: s.address })),
    },
  ];
});

const selection = computed<TransferSelection>(() => ({
  collectionIds: selected.http.filter((id) => id !== UNGROUPED),
  ungroupedRequests: selected.http.includes(UNGROUPED),
  connectionIds: [...selected.database],
  sshServerIds: [...selected.ssh],
}));

const summary = computed(() => {
  const list = items.value;
  if (!list) return '';
  const s = selection.value;
  const requests =
    list.collections.filter((c) => s.collectionIds.includes(c.id)).reduce((sum, c) => sum + c.requests, 0) +
    (s.ungroupedRequests ? list.ungroupedRequests : 0);
  const http = s.collectionIds.length
    ? `${plural(s.collectionIds.length, 'collection')} (${plural(requests, 'request')})`
    : s.ungroupedRequests
      ? plural(requests, 'request')
      : '';
  const parts = [
    http,
    s.connectionIds.length ? plural(s.connectionIds.length, 'connection') : '',
    s.sshServerIds.length ? plural(s.sshServerIds.length, 'SSH server') : '',
  ].filter(Boolean);
  return parts.length ? `Will export ${parts.join(', ')}.` : '';
});

const NOTHING = 'Choose at least one item.';
const problem = computed(() => {
  const s = selection.value;
  if (!s.collectionIds.length && !s.ungroupedRequests && !s.connectionIds.length && !s.sshServerIds.length) return NOTHING;
  if (!usePassword.value) return '';
  if (password.value.length < MIN_LENGTH) return `The password needs at least ${MIN_LENGTH} characters.`;
  if (password.value !== confirmation.value) return 'The passwords do not match.';
  return '';
});
/** Password problems are only shown once something was typed. */
const showProblem = computed(() => problem.value === NOTHING || Boolean(password.value || confirmation.value));

function toggleAll(area: Area, on: boolean): void {
  selected[area] = on ? (sections.value.find((s) => s.area === area)?.items.map((i) => i.id) ?? []) : [];
}

function onPasswordToggle(): void {
  if (usePassword.value) void nextTick(() => passwordInput.value?.focus());
}

onMounted(async () => {
  try {
    const list = await api.transfer.items();
    const preset = props.preset;
    const keep = (ids: string[] | undefined, known: string[]) => (preset ? (ids ?? []).filter((id) => known.includes(id)) : known);
    selected.http = [
      ...keep(preset?.collectionIds, list.collections.map((c) => c.id)),
      ...(list.ungroupedRequests && (preset ? preset.ungroupedRequests : true) ? [UNGROUPED] : []),
    ];
    selected.database = keep(preset?.connectionIds, list.connections.map((c) => c.id));
    selected.ssh = keep(preset?.sshServerIds, list.sshServers.map((s) => s.id));
    items.value = list;
  } catch (err) {
    toasts.error(err);
  }
});

async function submit(): Promise<void> {
  if (problem.value || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    const filePath = await api.transfer.exportFile(selection.value, usePassword.value ? password.value : null);
    if (filePath) {
      toasts.success(`Exported to ${filePath}`);
      emit('close');
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.export {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.intro {
  margin: 0;
  line-height: 1.5;
}
.loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
}
.section {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}
.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  cursor: pointer;
}
.section-icon {
  color: var(--text-muted);
}
.count {
  font-size: var(--text-xs);
}
.note {
  flex-basis: 100%;
  margin-left: 26px;
  font-size: var(--text-xs);
}
.items {
  max-height: 150px;
  margin: 0;
  padding: 2px 0 6px;
  overflow: auto;
  border-top: 1px solid var(--border);
  list-style: none;
}
.item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px 4px 34px;
  cursor: pointer;
}
.item:hover {
  background: var(--panel-hover);
}
.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-xs);
}
.empty {
  margin: 0;
  padding: 0 12px 10px 34px;
  font-size: var(--text-xs);
}
.option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
}
.option input {
  margin-top: 3px;
}
.option-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.4;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--text-sm);
}
.hint {
  min-height: 1em;
  margin: -4px 0 0;
  font-size: var(--text-xs);
}
.hint.warn {
  color: var(--warning, #fbbf24);
}
.error-box {
  white-space: pre-wrap;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
