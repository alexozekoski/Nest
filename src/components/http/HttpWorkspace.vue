<template>
  <div class="http-workspace">
    <SplitPane storage-key="http-sidebar" :initial="280" :min="200" :min-second="480">
      <template #first>
        <RequestSidebar />
      </template>
      <template #second>
        <div class="main">
          <TabBar v-if="tabs.length" :tabs="tabItems" :active-id="activeId" @select="selectTab" @close="closeTab">
            <template #actions>
              <button class="btn btn-ghost btn-icon btn-sm" title="New request" @click="newRequest(null)">
                <AppIcon name="plus" :size="14" />
              </button>
            </template>
          </TabBar>

          <div class="tab-content">
            <RequestEditor
              v-for="tab in tabs"
              v-show="tab.id === activeId"
              :key="tab.id"
              :ref="(el) => setEditorRef(tab.id, el)"
              :tab="tab"
            />
            <EmptyState
              v-if="!tabs.length"
              show-logo
              title="HTTP workspace"
              description="Build requests with params, headers, body and auth, then inspect the formatted response."
            >
              <button class="btn btn-primary" @click="newRequest(null)"><AppIcon name="plus" />New request</button>
            </EmptyState>
          </div>
        </div>
      </template>
    </SplitPane>
  </div>
</template>

<script setup lang="ts">
/** HTTP workspace (Postman-like): saved requests on the left, request tabs on the right. */
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useDialogs } from '@/composables/useDialogs';
import { useRequests } from '@/composables/useRequests';
import { useToasts } from '@/composables/useToasts';
import AppIcon from '../common/AppIcon.vue';
import EmptyState from '../common/EmptyState.vue';
import SplitPane from '../common/SplitPane.vue';
import TabBar from '../common/TabBar.vue';
import type { TabItem } from '../common/types';
import RequestEditor from './RequestEditor.vue';
import RequestSidebar from './RequestSidebar.vue';

const props = defineProps<{ active: boolean }>();

const requests = useRequests();
const { tabs, activeId } = requests;
const dialogs = useDialogs();
const toasts = useToasts();

/** Editor instances, used by keyboard shortcuts. */
const editors = new Map<string, InstanceType<typeof RequestEditor>>();

function setEditorRef(id: string, el: unknown): void {
  if (el) editors.set(id, el as InstanceType<typeof RequestEditor>);
  else editors.delete(id);
}

const tabItems = computed<TabItem[]>(() =>
  tabs.value.map((tab) => ({
    id: tab.id,
    title: tab.draft.name || 'Untitled request',
    tooltip: `${tab.draft.method} ${tab.draft.url}`,
    badge: tab.draft.method === 'DELETE' ? 'DEL' : tab.draft.method,
    badgeClass: `method-${tab.draft.method}`,
    dirty: requests.isDirty(tab),
  })),
);

function selectTab(id: string): void {
  activeId.value = id;
}

async function newRequest(collectionId: string | null): Promise<void> {
  try {
    await requests.newRequest(collectionId);
  } catch (error) {
    toasts.error(error);
  }
}

async function closeTab(id: string): Promise<void> {
  const tab = tabs.value.find((t) => t.id === id);
  if (tab && requests.isDirty(tab)) {
    const ok = await dialogs.confirm({
      title: 'Unsaved changes',
      message: `"${tab.draft.name}" has unsaved changes. Close it anyway?`,
      confirmLabel: 'Close without saving',
      danger: true,
    });
    if (!ok) return;
  }
  requests.closeTab(id);
}

/** Ctrl+S saves and Ctrl+Enter sends the active request while this workspace is visible. */
function onKeydown(event: KeyboardEvent): void {
  if (!props.active || !(event.ctrlKey || event.metaKey) || !activeId.value) return;
  const editor = editors.get(activeId.value);
  if (!editor) return;
  if (event.key.toLowerCase() === 's') {
    event.preventDefault();
    void editor.save();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    editor.send();
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown);
  try {
    await requests.load();
  } catch (error) {
    toasts.error(error);
  }
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<style scoped>
.http-workspace {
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
