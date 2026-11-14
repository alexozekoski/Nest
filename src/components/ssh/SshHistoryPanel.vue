<template>
  <aside class="history-panel">
    <div class="header">
      <div class="side-tabs" role="tablist" aria-label="Commands">
        <button class="side-tab" :class="{ active: tab === 'saved' }" role="tab" :aria-selected="tab === 'saved'" @click="tab = 'saved'">
          Saved <span class="count">{{ saved.length }}</span>
        </button>
        <button class="side-tab" :class="{ active: tab === 'history' }" role="tab" :aria-selected="tab === 'history'" @click="tab = 'history'">
          History <span class="count">{{ commands.length }}</span>
        </button>
      </div>
      <span class="spacer" />
      <button v-if="tab === 'saved'" class="btn btn-ghost btn-icon btn-sm" title="Save a command" @click="startForm()">
        <AppIcon name="plus" :size="14" />
      </button>
      <button
        v-else
        class="btn btn-ghost btn-icon btn-sm"
        title="Clear the history of this server"
        :disabled="!commands.length"
        @click="clearAll"
      >
        <AppIcon name="trash" :size="13" />
      </button>
      <button class="btn btn-ghost btn-icon btn-sm" title="Hide panel" @click="emit('hide')">
        <AppIcon name="x" :size="13" />
      </button>
    </div>
    <div class="filter">
      <AppIcon name="search" :size="13" class="filter-icon" />
      <input v-model="filter" class="input input-sm" placeholder="Search commands…" spellcheck="false" />
    </div>

    <!-- Saved commands -->
    <template v-if="tab === 'saved'">
      <form v-if="form" class="command-form" @submit.prevent="submitForm" @keydown.esc.stop="form = null">
        <input v-model="form.name" class="input input-sm" placeholder="Name (optional)" spellcheck="false" />
        <input
          ref="commandInput"
          v-model="form.command"
          class="input input-sm mono"
          placeholder="Command, e.g. df -h"
          spellcheck="false"
        />
        <div class="form-actions">
          <button type="button" class="btn btn-ghost btn-sm" @click="form = null">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm" :disabled="!form.command.trim() || savingForm">
            {{ form.id ? 'Save' : 'Add' }}
          </button>
        </div>
      </form>
      <ul v-if="visibleSaved.length" class="list">
        <li
          v-for="item in visibleSaved"
          :key="item.id"
          class="item saved-item"
          :title="`${item.command}\nClick: put in the terminal · Double-click or ▶: run`"
          @click="onClick(item.command)"
          @dblclick="onDoubleClick(item.command)"
        >
          <span class="text">
            <span class="name">{{ item.name }}</span>
            <span class="command">{{ item.command }}</span>
          </span>
          <span class="actions" @click.stop @dblclick.stop>
            <button class="btn btn-ghost btn-icon btn-sm" title="Run" @click="emit('run', item.command)">
              <AppIcon name="play" :size="10" />
            </button>
            <button class="btn btn-ghost btn-icon btn-sm" title="Edit" @click="startForm(item)">
              <AppIcon name="edit" :size="12" />
            </button>
            <button class="btn btn-ghost btn-icon btn-sm" title="Delete saved command" @click="removeSaved(item.id)">
              <AppIcon name="x" :size="12" />
            </button>
          </span>
        </li>
      </ul>
      <p v-else-if="filter" class="empty">No saved command matches “{{ filter }}”.</p>
      <p v-else-if="!form" class="empty">
        No saved commands. Click + to save one, or use the save button of a command in History. Saved commands are stored
        encrypted.
      </p>
    </template>

    <!-- History -->
    <template v-else>
      <ul v-if="visible.length" class="list">
        <li
          v-for="command in visible"
          :key="command"
          class="item"
          :title="`${command}\nClick: put in the terminal · Double-click or ▶: run`"
          @click="onClick(command)"
          @dblclick="onDoubleClick(command)"
        >
          <span class="command">{{ command }}</span>
          <span class="actions" @click.stop @dblclick.stop>
            <button class="btn btn-ghost btn-icon btn-sm" title="Run" @click="emit('run', command)">
              <AppIcon name="play" :size="10" />
            </button>
            <button class="btn btn-ghost btn-icon btn-sm" title="Save command" @click="saveFromHistory(command)">
              <AppIcon name="save" :size="12" />
            </button>
            <button class="btn btn-ghost btn-icon btn-sm" title="Remove from history" @click="void history.clear(serverId, command)">
              <AppIcon name="x" :size="12" />
            </button>
          </span>
        </li>
      </ul>
      <p v-else-if="filter" class="empty">No command matches “{{ filter }}”.</p>
      <p v-else class="empty">
        Commands you run on this server are remembered here (saved encrypted). In the terminal, ↑ / ↓ and Ctrl+R browse the
        server's own shell history.
      </p>
    </template>
  </aside>
</template>

<script setup lang="ts">
/**
 * Side panel of an SSH terminal:
 *  - Saved: commands kept for this server (a new server starts with "Files by size");
 *  - History: commands run on this server, newest first.
 * Click puts a command in the terminal; double-click or ▶ runs it.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useDialogs } from '@/composables/useDialogs';
import { usePersistentRef } from '@/composables/usePersistentRef';
import { useSshCommands } from '@/composables/useSshCommands';
import { useSshHistory } from '@/composables/useSshHistory';
import { useToasts } from '@/composables/useToasts';
import type { SshSavedCommand } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';

const props = defineProps<{ serverId: string }>();
const emit = defineEmits<{
  (e: 'insert', command: string): void;
  (e: 'run', command: string): void;
  (e: 'hide'): void;
}>();

const history = useSshHistory();
const savedCommands = useSshCommands();
const dialogs = useDialogs();
const toasts = useToasts();
const filter = ref('');
const tab = usePersistentRef<'saved' | 'history'>('ssh-side-tab', 'saved');

watch(
  () => props.serverId,
  (id) => {
    void history.ensureLoaded(id).catch((error) => toasts.error(error));
    void savedCommands.ensureLoaded(id).catch((error) => toasts.error(error));
  },
  { immediate: true },
);

const needle = computed(() => filter.value.trim().toLowerCase());

const commands = computed(() => history.history[props.serverId] ?? []);
const visible = computed(() => {
  const newestFirst = [...commands.value].reverse();
  return needle.value ? newestFirst.filter((c) => c.toLowerCase().includes(needle.value)) : newestFirst;
});

const saved = computed(() => savedCommands.commands[props.serverId] ?? []);
const visibleSaved = computed(() =>
  needle.value
    ? saved.value.filter((c) => c.name.toLowerCase().includes(needle.value) || c.command.toLowerCase().includes(needle.value))
    : saved.value,
);

/* A double-click also fires two clicks: wait a moment before treating a click as "insert". */
let clickTimer: number | undefined;
function onClick(command: string): void {
  window.clearTimeout(clickTimer);
  clickTimer = window.setTimeout(() => emit('insert', command), 220);
}
function onDoubleClick(command: string): void {
  window.clearTimeout(clickTimer);
  emit('run', command);
}
onBeforeUnmount(() => window.clearTimeout(clickTimer));

/* ------------------------------------------------------------- Saved commands */

const form = ref<{ id?: string; name: string; command: string } | null>(null);
const savingForm = ref(false);
const commandInput = ref<HTMLInputElement | null>(null);

function startForm(item?: SshSavedCommand, command = ''): void {
  tab.value = 'saved';
  filter.value = '';
  form.value = item ? { id: item.id, name: item.name, command: item.command } : { name: '', command };
  void nextTick(() => commandInput.value?.focus());
}

function saveFromHistory(command: string): void {
  startForm(undefined, command);
}

async function submitForm(): Promise<void> {
  if (!form.value || savingForm.value) return;
  savingForm.value = true;
  try {
    await savedCommands.save(props.serverId, form.value);
    form.value = null;
  } catch (error) {
    toasts.error(error);
  } finally {
    savingForm.value = false;
  }
}

async function removeSaved(id: string): Promise<void> {
  await savedCommands.remove(props.serverId, id).catch((error) => toasts.error(error));
}

/* -------------------------------------------------------------------- History */

async function clearAll(): Promise<void> {
  const ok = await dialogs.confirm({
    title: 'Clear history?',
    message: 'Forget every remembered command of this server? The shell history on the server is not changed.',
    confirmLabel: 'Clear history',
    danger: true,
  });
  if (ok) await history.clear(props.serverId).catch((error) => toasts.error(error));
}
</script>

<style scoped>
.history-panel {
  display: flex;
  flex-direction: column;
  width: 260px;
  min-width: 0;
  border-left: 1px solid var(--border);
  background: var(--panel);
}
.header {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 6px 0 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text-muted);
}
.side-tabs {
  display: flex;
  gap: 2px;
}
.side-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  cursor: pointer;
}
.side-tab:hover {
  color: var(--text);
}
.side-tab.active {
  background: var(--panel-hover);
  color: var(--text);
}
.command-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 8px 8px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}
.command-form .input {
  width: 100%;
}
.mono {
  font-family: var(--font-mono);
}
.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.saved-item {
  height: auto;
  min-height: 40px;
  padding-top: 4px;
  padding-bottom: 4px;
}
.text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.name {
  overflow: hidden;
  font-size: var(--text-sm);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.saved-item .command {
  color: var(--text-faint);
  font-size: var(--text-xs);
}
.count {
  color: var(--text-faint);
  font-size: var(--text-xs);
}
.spacer {
  flex: 1;
}
.filter {
  position: relative;
  padding: 8px;
}
.filter .input {
  width: 100%;
  padding-left: 26px;
}
.filter-icon {
  position: absolute;
  top: 15px;
  left: 16px;
  color: var(--text-faint);
}
.list {
  flex: 1;
  margin: 0;
  padding: 0 4px 8px;
  overflow: auto;
  list-style: none;
}
.item {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 4px 0 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.item:hover {
  background: var(--panel-hover);
}
.command {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actions {
  display: none;
}
.item:hover .actions {
  display: flex;
}
.empty {
  margin: 4px 0 0;
  padding: 0 14px;
  color: var(--text-faint);
  font-size: var(--text-sm);
  line-height: 1.5;
}
</style>
