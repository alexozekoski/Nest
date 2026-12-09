<template>
  <div class="app" :data-mode="mode">
    <AppHeader />
    <main class="workspaces">
      <!-- The workspaces stay mounted so switching keeps tabs, edits, responses and SSH sessions. -->
      <HttpWorkspace v-show="mode === 'http'" class="workspace" :active="mode === 'http'" />
      <DatabaseWorkspace v-show="mode === 'database'" class="workspace" :active="mode === 'database'" />
      <SshWorkspace v-show="mode === 'ssh'" class="workspace" :active="mode === 'ssh'" />
      <SshWorkspace v-show="mode === 'terminal'" class="workspace" local :active="mode === 'terminal'" />
    </main>
    <DialogHost />
    <ToastHost />
  </div>
</template>

<script setup lang="ts">
/**
 * Root component: header with the workspace switcher and the workspaces (HTTP, Database, SSH and
 * Terminal: consoles of this computer).
 */
import { onBeforeUnmount, onMounted, watchEffect } from 'vue';
import DialogHost from './components/common/DialogHost.vue';
import ToastHost from './components/common/ToastHost.vue';
import DatabaseWorkspace from './components/database/DatabaseWorkspace.vue';
import HttpWorkspace from './components/http/HttpWorkspace.vue';
import AppHeader from './components/layout/AppHeader.vue';
import SshWorkspace from './components/ssh/SshWorkspace.vue';
import { useAppMode } from './composables/useAppMode';
import type { AppMode } from './composables/useAppMode';
import { useBridge } from './composables/useBridge';
import { useImports } from './composables/useImports';
import { useSshSessions } from './composables/useSshSessions';

const TITLES: Record<AppMode, string> = { http: 'HTTP', database: 'Database', ssh: 'SSH', terminal: 'Terminal' };
const SHORTCUTS: Record<string, AppMode> = { '1': 'http', '2': 'database', '3': 'ssh', '4': 'terminal' };

const { mode, setMode } = useAppMode();
const imports = useImports();
const ssh = useSshSessions();
const bridge = useBridge();

/*
 * Events from the main process: SSH output, imports made outside the UI (inbox folder, command
 * line) and assistant-bridge commands.
 */
let stopListening: (() => void) | undefined;

// Mirror the mode on <html> so teleported dialogs pick up the right accent color too.
watchEffect(() => {
  document.documentElement.dataset.mode = mode.value;
  document.title = `Nest — ${TITLES[mode.value]}`;
});

/** Ctrl/Cmd + 1 / 2 / 3 / 4 open the HTTP, Database, SSH and Terminal workspaces. */
function onKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  const target = SHORTCUTS[event.key];
  if (!target) return;
  event.preventDefault();
  setMode(target);
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  stopListening = window.nest?.onEvent((event) => {
    if (event.type === 'ssh-data' || event.type === 'ssh-closed') ssh.handleEvent(event);
    else if (!bridge.handleEvent(event)) void imports.handleEvent(event);
  });
  void bridge.load().catch(() => undefined);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  stopListening?.();
});
</script>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.workspaces {
  position: relative;
  flex: 1;
  min-height: 0;
}
.workspace {
  position: absolute;
  inset: 0;
}
</style>
