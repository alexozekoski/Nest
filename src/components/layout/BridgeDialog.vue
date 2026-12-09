<template>
  <BaseModal title="Extension" :width="560" @close="emit('close')">
    <div class="bridge">
      <p class="muted intro">
        Lets an AI assistant (such as Claude) work with the open app. It only reaches the areas below, and nothing else on
        this computer. Turning the extension or an area off applies at once.
      </p>

      <label class="switch-row">
        <input type="checkbox" :checked="enabled" :disabled="busy" @change="toggle(($event.target as HTMLInputElement).checked)" />
        <span class="switch-label">
          <strong>{{ enabled ? 'Extension is on' : 'Extension is off' }}</strong>
          <span class="faint">{{ enabled ? 'Command files are answered.' : 'Command files are refused.' }}</span>
        </span>
      </label>

      <div class="areas" :class="{ disabled: !enabled }">
        <label v-for="area in AREAS" :key="area.scope" class="area">
          <input
            type="checkbox"
            :checked="status?.scopes[area.scope] ?? true"
            :disabled="busy || !enabled"
            @change="setScope(area.scope, ($event.target as HTMLInputElement).checked)"
          />
          <AppIcon :name="area.icon" :size="15" class="area-icon" />
          <span class="area-text">
            <strong>{{ area.label }}</strong>
            <span class="faint">{{ area.description }}</span>
          </span>
        </label>
      </div>

      <div class="connector">
        <div class="connector-head">
          <span class="switch-label">
            <strong>Claude extension</strong>
            <span class="faint">
              Lets the Claude desktop app use Nest directly, with the same rules as above. Save the file, then open it (or drag it
              to Claude → Settings → Extensions) and click Install. Only needed once: the switches above control access instantly.
            </span>
          </span>
          <button class="btn btn-sm" :disabled="savingExtension" @click="saveExtension">
            <span v-if="savingExtension" class="spinner small" /><AppIcon v-else name="download" :size="13" />Save extension…
          </button>
        </div>
        <p v-if="savedHint" class="connector-note ok-text">{{ savedHint }}</p>
      </div>

      <div class="activity">
        <div class="activity-title">Recent activity</div>
        <ul v-if="activity.length" class="activity-list">
          <li v-for="item in activity" :key="`${item.id}-${item.at}`" class="activity-item" :title="item.error ?? ''">
            <AppIcon :name="item.ok ? 'check' : 'alert'" :size="12" :class="item.ok ? 'ok' : 'failed'" />
            <span class="time">{{ time(item.at) }}</span>
            <code class="command">{{ item.command }}</code>
            <span v-if="item.error" class="error">{{ item.error }}</span>
          </li>
        </ul>
        <p v-else class="faint small">No commands yet.</p>
      </div>
    </div>
  </BaseModal>
</template>

<script setup lang="ts">
/** Turns the assistant bridge and its areas on or off, and shows what it did recently. */
import { computed, ref } from 'vue';
import { useBridge } from '@/composables/useBridge';
import { useToasts } from '@/composables/useToasts';
import { api } from '@/api';
import type { BridgeScope } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';

const emit = defineEmits<{ (e: 'close'): void }>();

const AREAS: { scope: BridgeScope; label: string; icon: string; description: string }[] = [
  {
    scope: 'http',
    label: 'HTTP',
    icon: 'globe',
    description: 'View, add, change and delete saved requests and collections. Includes tokens and passwords.',
  },
  {
    scope: 'database',
    label: 'Database',
    icon: 'database',
    description: 'Read what the open tabs show, and add new connections. Saved connections cannot be read or changed.',
  },
  { scope: 'ssh', label: 'SSH', icon: 'server', description: 'Add servers, open terminals, read them and run commands. Server passwords and keys are never shown.' },
  {
    scope: 'terminal',
    label: 'Terminal',
    icon: 'terminal',
    description: 'Open consoles of this computer (Command Prompt, PowerShell, shell) and run commands. Administrator consoles need your approval.',
  },
];

const { status, activity, load, configure } = useBridge();
const toasts = useToasts();
const busy = ref(false);
const savingExtension = ref(false);
const savedHint = ref('');

async function saveExtension(): Promise<void> {
  savingExtension.value = true;
  try {
    const saved = await api.bridge.saveClaudeExtension();
    if (!saved) return;
    savedHint.value = `Saved ${saved.filePath}. Open it to install it in Claude.${saved.cleaned.length ? ' The old connector entry was removed from Claude\'s settings.' : ''}`;
  } catch (error) {
    toasts.error(error);
  } finally {
    savingExtension.value = false;
  }
}
const enabled = computed(() => status.value?.enabled ?? false);

void load().catch((error) => toasts.error(error));

async function apply(changes: Parameters<typeof configure>[0]): Promise<void> {
  busy.value = true;
  try {
    await configure(changes);
  } catch (error) {
    toasts.error(error);
  } finally {
    busy.value = false;
  }
}

const toggle = (on: boolean) => apply({ enabled: on });
const setScope = (scope: BridgeScope, on: boolean) => apply({ scopes: { [scope]: on } });


function time(iso: string): string {
  return new Date(iso).toLocaleTimeString();
}
</script>

<style scoped>
.bridge {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.intro {
  margin: 0;
  line-height: 1.5;
}
.switch-row,
.area {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
}
.switch-row input,
.area input {
  margin-top: 3px;
}
.switch-label,
.area-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.4;
}
.areas {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}
.areas.disabled {
  opacity: 0.55;
}
.area-icon {
  margin-top: 2px;
  color: var(--text-muted);
}
.connector {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.connector-note {
  margin: 0;
  font-size: var(--text-xs);
  line-height: 1.4;
}
.connector-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.connector-head .btn {
  flex-shrink: 0;
}
.ok-text {
  color: var(--success, #34d399);
  word-break: break-all;
}
.error-text {
  color: var(--danger, #f87171);
}
.warn-text {
  color: var(--warning, #fbbf24);
}
.activity-title {
  margin-bottom: 6px;
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.activity-list {
  max-height: 180px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}
.activity-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  font-size: var(--text-sm);
}
.activity-item .time {
  color: var(--text-faint);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.activity-item .command {
  font-size: var(--text-xs);
}
.activity-item .error {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--danger, #f87171);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ok {
  color: var(--success, #34d399);
}
.failed {
  color: var(--danger, #f87171);
}
</style>
