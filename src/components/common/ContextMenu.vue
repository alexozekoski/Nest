<template>
  <Teleport to="body">
    <div class="menu-layer" @mousedown.self="emit('close')" @contextmenu.prevent.self="emit('close')">
      <div ref="menu" class="menu" role="menu" :style="position">
        <template v-for="(item, index) in items" :key="index">
          <div v-if="item.separator" class="separator" />
          <button
            v-else
            class="item"
            :class="{ danger: item.danger }"
            role="menuitem"
            :disabled="item.disabled"
            @click="run(item)"
          >
            <AppIcon v-if="item.icon" :name="item.icon" :size="14" />
            <span v-else class="icon-space" />
            <span>{{ item.label }}</span>
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/** Right-click menu rendered at the cursor position. */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from './AppIcon.vue';
import type { MenuItem } from './types';

const props = defineProps<{ x: number; y: number; items: MenuItem[] }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const menu = ref<HTMLElement | null>(null);
const position = ref<Record<string, string>>({ left: `${props.x}px`, top: `${props.y}px` });

function run(item: MenuItem): void {
  emit('close');
  void item.action?.();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('blur', close);
  await nextTick();
  // Keep the menu inside the window.
  const el = menu.value;
  if (!el) return;
  const { width, height } = el.getBoundingClientRect();
  const left = Math.min(props.x, window.innerWidth - width - 8);
  const top = Math.min(props.y, window.innerHeight - height - 8);
  position.value = { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` };
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('blur', close);
});

function close(): void {
  emit('close');
}
</script>

<style scoped>
.menu-layer {
  position: fixed;
  inset: 0;
  z-index: 150;
}
.menu {
  position: fixed;
  min-width: 200px;
  padding: 5px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--panel-raised);
  box-shadow: var(--shadow);
}
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.item:hover:not(:disabled) {
  background: var(--accent-soft);
}
.item:disabled {
  opacity: 0.4;
  cursor: default;
}
.item svg {
  color: var(--text-muted);
}
.item.danger,
.item.danger svg {
  color: var(--danger);
}
.item.danger:hover {
  background: var(--danger-soft);
}
.icon-space {
  width: 14px;
}
.separator {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
</style>
