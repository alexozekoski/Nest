<template>
  <div class="tabbar">
    <div class="tabs" role="tablist">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="tab"
        :class="{ active: tab.id === activeId }"
        role="tab"
        :aria-selected="tab.id === activeId"
        :title="tab.tooltip ?? tab.title"
        @click="emit('select', tab.id)"
        @mousedown.middle.prevent="emit('close', tab.id)"
      >
        <span v-if="tab.color" class="color-dot" :style="{ background: tab.color }" />
        <AppIcon v-if="tab.icon" :name="tab.icon" :size="14" class="tab-icon" />
        <span v-if="tab.badge" class="tab-badge" :class="tab.badgeClass">{{ tab.badge }}</span>
        <span class="tab-title">{{ tab.title }}</span>
        <button class="close" :class="{ dirty: tab.dirty }" title="Close (middle-click)" @click.stop="emit('close', tab.id)">
          <span class="dirty-dot" />
          <AppIcon name="x" :size="12" />
        </button>
      </div>
    </div>
    <div class="actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
/** Horizontal, scrollable tab strip used by both workspaces. */
import AppIcon from './AppIcon.vue';
import type { TabItem } from './types';

defineProps<{ tabs: TabItem[]; activeId: string | null }>();
const emit = defineEmits<{
  (e: 'select', id: string): void;
  (e: 'close', id: string): void;
}>();
</script>

<style scoped>
.tabbar {
  display: flex;
  align-items: stretch;
  height: 38px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-sunken);
}
.tabs {
  display: flex;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
}
.tabs::-webkit-scrollbar {
  height: 3px;
}
.tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  max-width: 240px;
  padding: 0 6px 0 12px;
  border-right: 1px solid var(--border);
  color: var(--text-muted);
  cursor: pointer;
}
.tab:hover {
  background: var(--panel);
  color: var(--text);
}
.tab.active {
  background: var(--panel);
  color: var(--text);
}
.tab.active::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--accent);
}
.color-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
}
.tab-icon {
  color: var(--text-faint);
}
.tab.active .tab-icon {
  color: var(--accent);
}
.tab-badge {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
}
.tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.close {
  position: relative;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-faint);
  cursor: pointer;
  opacity: 0;
}
.tab:hover .close,
.tab.active .close,
.close.dirty {
  opacity: 1;
}
.close:hover {
  background: var(--panel-hover);
  color: var(--text);
}
.dirty-dot {
  display: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--warning);
}
.close.dirty .dirty-dot {
  display: block;
}
.close.dirty svg {
  display: none;
}
.close.dirty:hover .dirty-dot {
  display: none;
}
.close.dirty:hover svg {
  display: block;
}
.actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
}
</style>
