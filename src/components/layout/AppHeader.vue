<template>
  <header class="header">
    <div class="brand">
      <img :src="logoUrl" alt="" class="logo" />
      <span class="wordmark">Nest</span>
    </div>

    <nav class="modes" role="tablist" aria-label="Workspace">
      <button
        v-for="item in modes"
        :key="item.value"
        class="mode"
        :class="{ active: mode === item.value }"
        role="tab"
        :aria-selected="mode === item.value"
        :title="`${item.label} (${item.shortcut})`"
        @click="setMode(item.value)"
      >
        <AppIcon :name="item.icon" :size="15" />
        <span>{{ item.label }}</span>
        <kbd>{{ item.shortcut }}</kbd>
      </button>
    </nav>

    <div class="right">
      <button
        class="btn btn-ghost btn-sm bridge-button"
        :class="{ on: bridge.status.value?.enabled }"
        :title="bridge.status.value?.enabled ? 'Extension: on' : 'Extension: off'"
        @click="bridgeOpen = true"
      >
        <AppIcon name="plug" :size="14" />Extension<span class="bridge-dot" />
      </button>
      <button class="btn btn-ghost btn-sm" title="Import a .nest export, a Postman collection or Nest JSON" @click="importOpen = true">
        <AppIcon name="download" :size="14" />Import
      </button>
      <button class="btn btn-ghost btn-sm" title="Export collections, connections and SSH servers to an encrypted .nest file" @click="exportDialog.show()">
        <AppIcon name="save" :size="14" />Export
      </button>
      <button class="btn btn-ghost btn-icon" title="About Nest" @click="openAbout">
        <AppIcon name="info" />
      </button>
    </div>

    <ImportDialog v-if="importOpen" @close="importOpen = false" />
    <ExportDialog v-if="exportDialog.open.value" :preset="exportDialog.preset.value" @close="exportDialog.close()" />
    <BridgeDialog v-if="bridgeOpen" @close="bridgeOpen = false" />

    <BaseModal v-if="aboutOpen" title="About Nest" :width="420" @close="aboutOpen = false">
      <div class="about">
        <img :src="logoUrl" alt="" class="about-logo" />
        <p class="about-title">Nest <span class="muted">v{{ info?.version ?? '…' }}</span></p>
        <p class="muted">HTTP client, database client and SSH terminal in one desktop app.</p>
        <dl v-if="info">
          <dt>Electron</dt>
          <dd>{{ info.electron }}</dd>
          <dt>Chromium</dt>
          <dd>{{ info.chrome }}</dd>
          <dt>Node.js</dt>
          <dd>{{ info.node }}</dd>
          <dt>Data folder</dt>
          <dd class="path">{{ info.userDataPath }}</dd>
        </dl>
      </div>
    </BaseModal>
  </header>
</template>

<script setup lang="ts">
/** Top bar: brand, workspace switcher (HTTP / Database / SSH), assistant bridge, import, export and the About dialog. */
import { ref } from 'vue';
import { api } from '@/api';
import logoUrl from '@/assets/logo.svg';
import { useAppMode } from '@/composables/useAppMode';
import type { AppMode } from '@/composables/useAppMode';
import { useBridge } from '@/composables/useBridge';
import { useExportDialog } from '@/composables/useExportDialog';
import { useToasts } from '@/composables/useToasts';
import type { AppInfo } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';
import BridgeDialog from './BridgeDialog.vue';
import ExportDialog from './ExportDialog.vue';
import ImportDialog from './ImportDialog.vue';

const { mode, setMode } = useAppMode();
const toasts = useToasts();
const isMac = window.nest?.platform === 'darwin';

const modes: { value: AppMode; label: string; icon: string; shortcut: string }[] = [
  { value: 'http', label: 'HTTP', icon: 'globe', shortcut: `${isMac ? '⌘' : 'Ctrl+'}1` },
  { value: 'database', label: 'Database', icon: 'database', shortcut: `${isMac ? '⌘' : 'Ctrl+'}2` },
  { value: 'ssh', label: 'SSH', icon: 'server', shortcut: `${isMac ? '⌘' : 'Ctrl+'}3` },
  { value: 'terminal', label: 'Terminal', icon: 'terminal', shortcut: `${isMac ? '⌘' : 'Ctrl+'}4` },
];

const aboutOpen = ref(false);
const importOpen = ref(false);
const bridgeOpen = ref(false);
const exportDialog = useExportDialog();
const bridge = useBridge();
const info = ref<AppInfo | null>(null);

async function openAbout(): Promise<void> {
  aboutOpen.value = true;
  try {
    info.value = await api.app.info();
  } catch (error) {
    toasts.error(error);
  }
}
</script>

<style scoped>
.header {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  height: 48px;
  padding: 0 12px 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  -webkit-app-region: no-drag;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.logo {
  width: 26px;
  height: 26px;
}
.wordmark {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--brand-color);
}
.bridge-dot {
  width: 7px;
  height: 7px;
  margin-left: 2px;
  border-radius: 50%;
  background: var(--text-faint);
}
.bridge-button.on .bridge-dot {
  background: var(--success, #34d399);
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.18);
}
.modes {
  display: flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-sunken);
}
.mode {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.mode:hover {
  color: var(--text);
}
.mode.active {
  background: var(--panel-raised);
  color: var(--text);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 2px 8px rgba(0, 0, 0, 0.3);
}
.mode.active svg {
  color: var(--accent);
}
kbd {
  padding: 1px 5px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  color: var(--text-faint);
  font-family: var(--font-ui);
  font-size: 10px;
  font-weight: 500;
}
.right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.about {
  text-align: center;
}
.about-logo {
  width: 64px;
  height: 64px;
}
.about-title {
  margin: 8px 0 2px;
  font-size: 16px;
  font-weight: 700;
}
.about dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 14px;
  margin: 18px 0 0;
  text-align: left;
}
.about dt {
  color: var(--text-muted);
}
.about dd {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}
.about .path {
  word-break: break-all;
  user-select: text;
}
</style>
