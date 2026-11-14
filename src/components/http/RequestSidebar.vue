<template>
  <aside class="sidebar">
    <div class="sidebar-header">
      <span class="title">Collections</span>
      <span class="spacer" />
      <button class="btn btn-ghost btn-icon btn-sm" title="New request" @click="newRequest(null)"><AppIcon name="plus" /></button>
      <button class="btn btn-ghost btn-icon btn-sm" title="New collection" @click="newCollection"><AppIcon name="folder" /></button>
    </div>

    <div class="filter">
      <AppIcon name="search" :size="14" class="filter-icon" />
      <input v-model="filter" class="input input-sm" placeholder="Filter requests…" />
    </div>

    <div class="list">
      <div v-if="!store.requests.length && !store.collections.length" class="list-empty">
        <p>No saved requests yet.</p>
        <button class="btn btn-sm btn-primary" @click="newRequest(null)"><AppIcon name="plus" />New request</button>
      </div>

      <!-- Standalone requests -->
      <div
        v-for="request in filtered(null)"
        :key="request.id"
        class="item request depth-0"
        :class="{ active: request.id === activeId }"
        @click="openRequest(request.id)"
        @contextmenu.prevent="openRequestMenu($event, request)"
      >
        <span class="method" :class="`method-${request.method}`">{{ shortMethod(request.method) }}</span>
        <span class="label">{{ request.name }}</span>
        <button class="btn btn-ghost btn-icon btn-sm more" title="More" @click.stop="openRequestMenu($event, request)">
          <AppIcon name="more" :size="14" />
        </button>
      </div>

      <!-- Collections -->
      <template v-for="collection in store.collections" :key="collection.id">
        <div
          v-if="!filter || filtered(collection.id).length"
          class="item collection"
          @click="toggle(collection.id)"
          @contextmenu.prevent="openCollectionMenu($event, collection)"
        >
          <AppIcon :name="isExpanded(collection.id) ? 'chevron-down' : 'chevron-right'" :size="14" class="chevron" />
          <AppIcon name="folder" :size="14" class="folder" />
          <span class="label">{{ collection.name }}</span>
          <span class="count">{{ countIn(collection.id) }}</span>
          <span class="item-actions" @click.stop>
            <button class="btn btn-ghost btn-icon btn-sm" title="Add request" @click="newRequest(collection.id)"><AppIcon name="plus" :size="14" /></button>
            <button class="btn btn-ghost btn-icon btn-sm" title="More" @click="openCollectionMenu($event, collection)"><AppIcon name="more" :size="14" /></button>
          </span>
        </div>
        <template v-if="isExpanded(collection.id) || filter">
          <div
            v-for="request in filtered(collection.id)"
            :key="request.id"
            class="item request depth-1"
            :class="{ active: request.id === activeId }"
            @click="openRequest(request.id)"
            @contextmenu.prevent="openRequestMenu($event, request)"
          >
            <span class="method" :class="`method-${request.method}`">{{ shortMethod(request.method) }}</span>
            <span class="label">{{ request.name }}</span>
            <button class="btn btn-ghost btn-icon btn-sm more" title="More" @click.stop="openRequestMenu($event, request)">
              <AppIcon name="more" :size="14" />
            </button>
          </div>
          <div v-if="!filter && !countIn(collection.id)" class="item placeholder depth-1">Empty collection</div>
        </template>
      </template>
    </div>

    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @close="menu = null" />
  </aside>
</template>

<script setup lang="ts">
/** Saved requests grouped in collections. Right-click an item for more actions. */
import { ref } from 'vue';
import { useDialogs } from '@/composables/useDialogs';
import { useExportDialog } from '@/composables/useExportDialog';
import { usePersistentRef } from '@/composables/usePersistentRef';
import { useRequests } from '@/composables/useRequests';
import { useToasts } from '@/composables/useToasts';
import type { HttpMethod, HttpRequestDefinition, RequestCollection } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import ContextMenu from '../common/ContextMenu.vue';
import type { MenuItem } from '../common/types';

const requests = useRequests();
const { store, activeId, openRequest } = requests;
const dialogs = useDialogs();
const exportDialog = useExportDialog();
const toasts = useToasts();

const filter = ref('');
const expanded = usePersistentRef<string[]>('http:expanded', []);
const menu = ref<{ x: number; y: number; items: MenuItem[] } | null>(null);

const isExpanded = (id: string) => expanded.value.includes(id);

function toggle(id: string): void {
  expanded.value = isExpanded(id) ? expanded.value.filter((x) => x !== id) : [...expanded.value, id];
}

function shortMethod(method: HttpMethod): string {
  return method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method;
}

function countIn(collectionId: string): number {
  return store.requests.filter((r) => r.collectionId === collectionId).length;
}

/** Requests of a collection (or standalone ones) matching the filter. */
function filtered(collectionId: string | null): HttpRequestDefinition[] {
  const term = filter.value.trim().toLowerCase();
  return store.requests.filter(
    (r) =>
      r.collectionId === collectionId &&
      (!term || r.name.toLowerCase().includes(term) || r.url.toLowerCase().includes(term)),
  );
}

async function run(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    toasts.error(error);
  }
}

async function newRequest(collectionId: string | null): Promise<void> {
  if (collectionId && !isExpanded(collectionId)) toggle(collectionId);
  await run(() => requests.newRequest(collectionId));
}

async function newCollection(): Promise<void> {
  const name = await dialogs.prompt({ title: 'New collection', label: 'Name', placeholder: 'My API', confirmLabel: 'Create' });
  if (!name) return;
  await run(async () => {
    const collection = await requests.createCollection(name);
    if (!isExpanded(collection.id)) toggle(collection.id);
  });
}

async function renameCollection(collection: RequestCollection): Promise<void> {
  const name = await dialogs.prompt({ title: 'Rename collection', label: 'Name', value: collection.name, confirmLabel: 'Rename' });
  if (name && name !== collection.name) await run(() => requests.renameCollection(collection.id, name));
}

async function deleteCollection(collection: RequestCollection): Promise<void> {
  const count = countIn(collection.id);
  const ok = await dialogs.confirm({
    title: 'Delete collection',
    message: `Delete "${collection.name}"${count ? ` and its ${count} request(s)` : ''}?`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (ok) await run(() => requests.deleteCollection(collection.id));
}

async function renameRequest(request: HttpRequestDefinition): Promise<void> {
  const name = await dialogs.prompt({ title: 'Rename request', label: 'Name', value: request.name, confirmLabel: 'Rename' });
  if (name && name !== request.name) await run(() => requests.renameRequest(request.id, name));
}

async function deleteRequest(request: HttpRequestDefinition): Promise<void> {
  const ok = await dialogs.confirm({
    title: 'Delete request',
    message: `Delete "${request.name}"?`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (ok) await run(() => requests.deleteRequest(request.id));
}

function openCollectionMenu(event: MouseEvent, collection: RequestCollection): void {
  menu.value = {
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: 'Add request', icon: 'plus', action: () => newRequest(collection.id) },
      { label: 'Rename…', icon: 'edit', action: () => renameCollection(collection) },
      {
        label: 'Export…',
        icon: 'save',
        action: () => exportDialog.show({ collectionIds: [collection.id], ungroupedRequests: false, connectionIds: [], sshServerIds: [] }),
      },
      { separator: true },
      { label: 'Delete collection', icon: 'trash', danger: true, action: () => deleteCollection(collection) },
    ],
  };
}

function openRequestMenu(event: MouseEvent, request: HttpRequestDefinition): void {
  menu.value = {
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: 'Open', icon: 'send', action: () => openRequest(request.id) },
      { label: 'Rename…', icon: 'edit', action: () => renameRequest(request) },
      { label: 'Duplicate', icon: 'copy', action: () => run(() => requests.duplicateRequest(request.id)) },
      { separator: true },
      { label: 'Delete request', icon: 'trash', danger: true, action: () => deleteRequest(request) },
    ],
  };
}
</script>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--panel);
}
.sidebar-header {
  display: flex;
  align-items: center;
  gap: 2px;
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
  padding: 8px;
}
.filter .input {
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
  padding: 0 4px 12px;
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
.item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 6px 0 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  white-space: nowrap;
}
.item:hover {
  background: var(--panel-hover);
}
.item.active {
  background: var(--accent-soft);
}
.collection {
  padding-left: 4px;
  font-weight: 600;
}
.depth-1 {
  padding-left: 30px;
}
.chevron {
  color: var(--text-faint);
}
.folder {
  color: var(--warning);
  opacity: 0.85;
}
.method {
  width: 34px;
  flex: none;
  font-size: 10px;
  text-align: right;
}
.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.count {
  color: var(--text-faint);
  font-size: var(--text-xs);
}
.item-actions,
.more {
  display: none;
}
.item:hover .item-actions {
  display: flex;
}
.item:hover .more {
  display: grid;
}
.item:hover .count {
  display: none;
}
.placeholder {
  color: var(--text-faint);
  font-style: italic;
  cursor: default;
}
.placeholder:hover {
  background: none;
}
</style>
