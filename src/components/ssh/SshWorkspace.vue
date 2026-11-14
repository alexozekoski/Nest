<template>
  <div class="ssh-workspace">
    <SplitPane storage-key="ssh-sidebar" :initial="260" :min="200" :min-second="420">
      <template #first>
        <SshServerList
          @new-server="openDialog(null)"
          @open="openOrFocus"
          @new-terminal="newTerminal"
          @edit="openDialog"
          @duplicate="duplicate"
          @forget-host-key="forgetHostKey"
          @delete="remove"
        />
      </template>

      <template #second>
        <div class="main">
          <TabBar v-if="tabs.length" :tabs="tabItems" :active-id="activeId" @select="activeId = $event" @close="closeTab">
            <template #actions>
              <button
                class="btn btn-ghost btn-icon btn-sm"
                title="New terminal for the same server"
                :disabled="!activeTab || !getServer(activeTab.serverId)"
                @click="activeTab && openTab(activeTab.serverId)"
              >
                <AppIcon name="plus" :size="14" />
              </button>
            </template>
          </TabBar>

          <div class="tab-content">
            <SshTerminalTab
              v-for="tab in tabs"
              v-show="tab.id === activeId"
              :key="tab.id"
              :tab="tab"
              :active="active && tab.id === activeId"
            />

            <EmptyState
              v-if="!tabs.length"
              show-logo
              title="SSH workspace"
              :description="
                servers.length
                  ? 'Pick a server on the left to open a terminal.'
                  : 'Save an SSH server (password or private key) and open terminals to run commands on it.'
              "
            >
              <button class="btn btn-primary" @click="openDialog(null)"><AppIcon name="plus" />New server</button>
            </EmptyState>
          </div>
        </div>
      </template>
    </SplitPane>

    <SshServerDialog v-if="dialog.open" :server="dialog.server" @close="dialog.open = false" @saved="onSaved" />
  </div>
</template>

<script setup lang="ts">
/** SSH workspace: saved servers on the left, terminal tabs on the right. */
import { computed, onMounted, reactive } from 'vue';
import { api } from '@/api';
import { useDialogs } from '@/composables/useDialogs';
import { serverAddress, useSshServers } from '@/composables/useSshServers';
import { useSshSessions } from '@/composables/useSshSessions';
import { useToasts } from '@/composables/useToasts';
import type { SshServerConfig } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import EmptyState from '../common/EmptyState.vue';
import SplitPane from '../common/SplitPane.vue';
import TabBar from '../common/TabBar.vue';
import type { TabItem } from '../common/types';
import SshServerDialog from './SshServerDialog.vue';
import SshServerList from './SshServerList.vue';
import SshTerminalTab from './SshTerminalTab.vue';

defineProps<{ active: boolean }>();

const { servers, load, getServer, remove: removeServer } = useSshServers();
const { tabs, activeId, activeTab, openTab, closeTab: close } = useSshSessions();
const dialogs = useDialogs();
const toasts = useToasts();

const dialog = reactive<{ open: boolean; server: SshServerConfig | null }>({ open: false, server: null });

const tabItems = computed<TabItem[]>(() =>
  tabs.value.map((tab) => {
    const server = getServer(tab.serverId);
    return {
      id: tab.id,
      title: server?.name ?? 'Deleted server',
      tooltip: server ? `${serverAddress(server)} · ${tab.status}` : tab.status,
      icon: 'terminal',
      color: server?.color,
    };
  }),
);

function openDialog(server: SshServerConfig | null): void {
  dialog.server = server;
  dialog.open = true;
}

function duplicate(server: SshServerConfig): void {
  openDialog({ ...server, id: '', name: `${server.name} (copy)`, createdAt: '', updatedAt: '' });
}

/** Focuses the newest terminal of the server, or opens one. */
function openOrFocus(server: SshServerConfig): void {
  const existing = [...tabs.value].reverse().find((t) => t.serverId === server.id);
  if (existing) activeId.value = existing.id;
  else openTab(server.id);
}

function newTerminal(server: SshServerConfig): void {
  openTab(server.id);
}

function onSaved(server: SshServerConfig, isNew: boolean): void {
  toasts.success(isNew ? `Server "${server.name}" created` : `Server "${server.name}" saved`);
  if (isNew) openTab(server.id);
}

async function forgetHostKey(server: SshServerConfig): Promise<void> {
  try {
    const removed = await api.ssh.forgetHostKey(server);
    toasts.info(removed ? `Host key of ${server.host} forgotten: the next connection saves the new key.` : `No host key was saved for ${server.host}.`);
  } catch (error) {
    toasts.error(error);
  }
}

async function remove(server: SshServerConfig): Promise<void> {
  const ok = await dialogs.confirm({
    title: 'Delete server?',
    message: `Delete "${server.name}" and its command history? Open terminals of this server are closed.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    for (const tab of tabs.value.filter((t) => t.serverId === server.id)) await close(tab.id);
    await removeServer(server.id);
  } catch (error) {
    toasts.error(error);
  }
}

async function closeTab(id: string): Promise<void> {
  const tab = tabs.value.find((t) => t.id === id);
  if (tab?.status === 'connected') {
    const ok = await dialogs.confirm({
      title: 'Close terminal?',
      message: 'The SSH session is still open. Close it? Programs running in this shell are stopped.',
      confirmLabel: 'Close terminal',
    });
    if (!ok) return;
  }
  await close(id);
}

onMounted(async () => {
  try {
    await load();
  } catch (error) {
    toasts.error(error);
  }
});
</script>

<style scoped>
.ssh-workspace {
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
