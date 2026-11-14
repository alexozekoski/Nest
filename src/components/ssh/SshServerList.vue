<template>
  <aside class="explorer">
    <div class="explorer-header">
      <span class="title">SSH servers</span>
      <button class="btn btn-ghost btn-icon btn-sm" title="New server" @click="emit('new-server')">
        <AppIcon name="plus" />
      </button>
    </div>

    <div v-if="servers.length > 5" class="filter">
      <AppIcon name="search" :size="14" class="filter-icon" />
      <input v-model="filter" class="input input-sm" placeholder="Filter servers…" />
    </div>

    <div class="list" role="list">
      <div v-if="!servers.length" class="list-empty">
        <p>No servers yet.</p>
        <button class="btn btn-sm btn-primary" @click="emit('new-server')"><AppIcon name="plus" />New server</button>
      </div>

      <div
        v-for="server in visible"
        :key="server.id"
        class="server"
        role="listitem"
        :title="`${server.name}\n${serverAddress(server)} · ${server.auth === 'key' ? 'private key' : 'password'}\nClick to open a terminal`"
        @click="emit('open', server)"
        @contextmenu.prevent="openMenu($event, server)"
      >
        <ServerIcon :logo="server.logo" :color="server.color" :size="18" />
        <span class="text">
          <span class="label">{{ server.name }}</span>
          <span class="address">{{ serverAddress(server) }}</span>
        </span>
        <span v-if="openCount(server.id)" class="sessions" :title="`${openCount(server.id)} open terminal(s)`">
          {{ openCount(server.id) }}
        </span>
        <span class="node-actions" @click.stop>
          <button class="btn btn-ghost btn-icon btn-sm" title="New terminal" @click="emit('new-terminal', server)">
            <AppIcon name="terminal" :size="14" />
          </button>
          <button class="btn btn-ghost btn-icon btn-sm" title="More" @click="openMenu($event, server)">
            <AppIcon name="more" :size="14" />
          </button>
        </span>
      </div>
    </div>

    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @close="menu = null" />
  </aside>
</template>

<script setup lang="ts">
/** Sidebar of the SSH workspace: saved servers, with actions to open terminals and edit them. */
import { computed, ref } from 'vue';
import { useExportDialog } from '@/composables/useExportDialog';
import { serverAddress, useSshServers } from '@/composables/useSshServers';
import { useSshSessions } from '@/composables/useSshSessions';
import type { SshServerConfig } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import ContextMenu from '../common/ContextMenu.vue';
import type { MenuItem } from '../common/types';
import ServerIcon from './ServerIcon.vue';

const emit = defineEmits<{
  (e: 'new-server'): void;
  (e: 'open', server: SshServerConfig): void;
  (e: 'new-terminal', server: SshServerConfig): void;
  (e: 'edit', server: SshServerConfig): void;
  (e: 'duplicate', server: SshServerConfig): void;
  (e: 'forget-host-key', server: SshServerConfig): void;
  (e: 'delete', server: SshServerConfig): void;
}>();

const { servers } = useSshServers();
const { tabs } = useSshSessions();
const exportDialog = useExportDialog();
const filter = ref('');
const menu = ref<{ x: number; y: number; items: MenuItem[] } | null>(null);

const visible = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  if (!needle) return servers.value;
  return servers.value.filter((s) => `${s.name} ${serverAddress(s)}`.toLowerCase().includes(needle));
});

function openCount(serverId: string): number {
  return tabs.value.filter((t) => t.serverId === serverId && (t.status === 'connected' || t.status === 'connecting')).length;
}

function openMenu(event: MouseEvent, server: SshServerConfig): void {
  menu.value = {
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: 'New terminal', icon: 'terminal', action: () => emit('new-terminal', server) },
      { label: 'Edit…', icon: 'edit', action: () => emit('edit', server) },
      { label: 'Duplicate', icon: 'copy', action: () => emit('duplicate', server) },
      { label: 'Copy address', icon: 'copy', action: () => navigator.clipboard.writeText(serverAddress(server)) },
      {
        label: 'Export…',
        icon: 'save',
        action: () => exportDialog.show({ collectionIds: [], ungroupedRequests: false, connectionIds: [], sshServerIds: [server.id] }),
      },
      { separator: true },
      { label: 'Forget host key', icon: 'key', action: () => emit('forget-host-key', server) },
      { label: 'Delete', icon: 'trash', danger: true, action: () => emit('delete', server) },
    ],
  };
}
</script>

<style scoped>
.explorer {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--panel);
}
.explorer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 38px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--border);
}
.title {
  color: var(--text-muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.filter {
  position: relative;
  padding: 8px 8px 0;
}
.filter .input {
  width: 100%;
  padding-left: 28px;
}
.filter-icon {
  position: absolute;
  top: 14px;
  left: 17px;
  color: var(--text-faint);
}
.list {
  flex: 1;
  overflow: auto;
  padding: 6px 4px 12px;
}
.list-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px 12px;
  color: var(--text-muted);
  text-align: center;
}
.list-empty p {
  margin: 0;
}
.server {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 42px;
  padding: 0 6px 0 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.server:hover {
  background: var(--panel-hover);
}
.text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}
.label,
.address {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.label {
  font-weight: 600;
}
.address {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}
.sessions {
  min-width: 18px;
  padding: 1px 5px;
  border-radius: 9px;
  background: rgba(52, 211, 153, 0.16);
  color: var(--success);
  font-size: var(--text-xs);
  font-weight: 700;
  text-align: center;
}
.node-actions {
  display: none;
  gap: 2px;
}
.server:hover .node-actions {
  display: flex;
}
.server:hover .sessions {
  display: none;
}
</style>
