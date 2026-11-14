<template>
  <div class="table-tab">
    <div class="subtabs">
      <button class="subtab" :class="{ active: view === 'data' }" @click="view = 'data'">
        <AppIcon name="table" :size="14" />Data
      </button>
      <button class="subtab" :class="{ active: view === 'structure' }" @click="showStructure">
        <AppIcon name="columns" :size="14" />Structure
      </button>
      <span class="spacer" />
      <span class="crumbs">
        <span class="faint">{{ connectionName }}</span>
        <AppIcon name="chevron-right" :size="12" class="faint" />
        <span class="faint">{{ tab.schema }}</span>
        <AppIcon name="chevron-right" :size="12" class="faint" />
        <strong>{{ tab.table }}</strong>
        <span v-if="tab.tableType === 'view'" class="badge">VIEW</span>
      </span>
    </div>

    <DataGrid
      v-show="view === 'data'"
      ref="grid"
      :connection-id="tab.connectionId"
      :schema="tab.schema"
      :table="tab.table"
      :readonly="tab.tableType === 'view'"
      @dirty="emit('dirty', $event)"
    />
    <StructureView
      v-if="structureMounted"
      v-show="view === 'structure'"
      :connection-id="tab.connectionId"
      :schema="tab.schema"
      :table="tab.table"
      :readonly="tab.tableType === 'view'"
      @changed="grid?.reload()"
    />
  </div>
</template>

<script setup lang="ts">
/** A table or view opened from the explorer: "Data" grid and "Structure" editor. */
import { computed, onBeforeUnmount, ref } from 'vue';
import { registerDbTab } from '@/bridge/registry';
import { useConnections } from '@/composables/useConnections';
import type { TableTabState } from '@/composables/useDatabaseTabs';
import AppIcon from '../common/AppIcon.vue';
import DataGrid from './DataGrid.vue';
import StructureView from './StructureView.vue';

const props = defineProps<{ tab: TableTabState }>();
const emit = defineEmits<{ (e: 'dirty', dirty: boolean): void }>();

const { getConnection } = useConnections();
const view = ref<'data' | 'structure'>('data');
/** The structure view is created on first use and then kept alive. */
const structureMounted = ref(false);
const grid = ref<InstanceType<typeof DataGrid> | null>(null);

const connectionName = computed(() => getConnection(props.tab.connectionId)?.name ?? '');

function showStructure(): void {
  structureMounted.value = true;
  view.value = 'structure';
}

// The assistant bridge can read what this tab shows (db.tabs.get).
onBeforeUnmount(registerDbTab(props.tab.id, (maxRows) => ({ view: view.value, ...(grid.value?.snapshot(maxRows) ?? {}) })));

defineExpose({
  /** Saves pending grid edits. */
  save: () => grid.value?.save(),
});
</script>

<style scoped>
.table-tab {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.crumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
}
</style>
