<template>
  <div class="ssh-workspace">
    <SplitPane storage-key="ssh-sidebar" :initial="260" :min="200" :min-second="420">
      <template #first>
        <SshServerList
          :local="local"
          @new-server="openDialog(null)"
          @open-local="openTab"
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
          <TabBar v-if="ownTabs.length" :tabs="tabItems" :active-id="selected" @select="selected = $event" @close="closeTab">
            <template #actions>
              <button
                class="btn btn-ghost btn-icon btn-sm"
                :title="local ? 'New console of the same kind' : 'New terminal for the same server'"
                :disabled="!selectedTab || !getServer(selectedTab.serverId)"
                @click="selectedTab && openTab(selectedTab.serverId)"
              >
                <AppIcon name="plus" :size="14" />
              </button>
            </template>
          </TabBar>

          <div class="tab-content">
            <SshTerminalTab
              v-for="tab in ownTabs"
              v-show="tab.id === selected"
              :key="tab.id"
              :tab="tab"
              :active="active && tab.id === selected"
            />

            <EmptyState
              v-if="!ownTabs.length && local"
              show-logo
              title="Terminal"
              description="Open a console of this computer on the left. The shield button opens it as administrator."
            >
              <button v-if="defaultProfile" class="btn btn-primary" @click="openTab(defaultProfile.id)">
                <AppIcon name="terminal" />Open {{ defaultProfile.name }}
              </button>
            </EmptyState>
            <EmptyState
              v-else-if="!ownTabs.length"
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

    <SshServerDialog v-if="!local && dialog.open" :server="dialog.server" @close="dialog.open = false" @saved="onSaved" />
  </div>
</template>

<script setup lang="ts">
/**
 * Terminal tabs with a list on the left. Used twice:
 *  - SSH workspace: saved servers and their terminals;
 *  - Terminal workspace (`local`): consoles of this computer (Command Prompt, PowerShell, shell).
 */
import { computed, onBeforeUnmount, onMounted, reactive } from 'vue';
import { api } from '@/api';
import { useDialogs } from '@/composables/useDialogs';
import { serverAddress, useSshServers } from '@/composables/useSshServers';
import { useLocalTerminals } from '@/composables/useLocalTerminals';
import { useSshSessions } from '@/composables/useSshSessions';
import { isLocalId } from '@/shared/localTerminal';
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

const props = defineProps<{ active: boolean; local?: boolean }>();

const { servers, load, getServer, remove: removeServer } = useSshServers();
const { tabs, activeId, activeLocalId, openTab, closeTab: close, restore: restoreTabs, persistNow } = useSshSessions();
const dialogs = useDialogs();
const toasts = useToasts();
const { load: loadLocal, profiles } = useLocalTerminals();

/** Tabs of this workspace: SSH sessions, or consoles of this computer. */
const ownTabs = computed(() => tabs.value.filter((t) => isLocalId(t.serverId) === Boolean(props.local)));
const selected = computed<string | null>({
  get: () => (props.local ? activeLocalId.value : activeId.value),
  set: (id) => {
    if (props.local) activeLocalId.value = id;
    else activeId.value = id;
  },
});
const selectedTab = computed(() => ownTabs.value.find((t) => t.id === selected.value) ?? null);
const defaultProfile = computed(() => profiles.value.find((p) => !p.admin));

const dialog = reactive<{ open: boolean; server: SshServerConfig | null }>({ open: false, server: null });

const tabItems = computed<TabItem[]>(() =>
  ownTabs.value.map((tab) => {
    const server = getServer(tab.serverId);
    return {
      id: tab.id,
      title: server?.name ?? 'Deleted server',
      tooltip: server ? `${serverAddress(server)} · ${tab.status}` : tab.status,
      icon: props.local ? (/:admin$/.test(tab.serverId) ? 'shield' : 'terminal') : 'server',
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
  if (existing) selected.value = existing.id;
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
      message: `The ${isLocalId(tab.serverId) ? 'console' : 'SSH session'} is still open. Close it? Programs running in this shell are stopped.`,
      confirmLabel: 'Close terminal',
    });
    if (!ok) return;
  }
  await close(id);
}

onMounted(async () => {
  const local = loadLocal().catch((error) => toasts.error(error));
  if (props.local) return; // the SSH workspace loads the servers and restores the saved tabs of both
  try {
    await load();
  } catch (error) {
    toasts.error(error);
  }
  await local;
  // Bring back the terminals that were open when Nest was closed.
  await restoreTabs((serverId) => Boolean(getServer(serverId))).catch((error) => toasts.error(error));
  window.addEventListener('beforeunload', persistNow);
});

onBeforeUnmount(() => window.removeEventListener('beforeunload', persistNow));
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
