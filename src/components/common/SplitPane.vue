<template>
  <div ref="root" class="split" :class="direction">
    <div class="pane first" :style="firstStyle">
      <slot name="first" />
    </div>
    <div class="handle" :class="{ dragging }" @pointerdown="startDrag" />
    <div class="pane second">
      <slot name="second" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Two resizable panes separated by a draggable handle.
 *
 * `horizontal` puts the panes side by side, `vertical` stacks them. The size of the
 * first pane (in pixels) is remembered when `storageKey` is set.
 */
import { computed, ref } from 'vue';
import type { Ref } from 'vue';
import { usePersistentRef } from '@/composables/usePersistentRef';

const props = withDefaults(
  defineProps<{
    direction?: 'horizontal' | 'vertical';
    storageKey?: string;
    /** Initial size of the first pane in pixels. */
    initial?: number;
    /** Minimum size of the first pane. */
    min?: number;
    /** Minimum size left for the second pane. */
    minSecond?: number;
  }>(),
  { direction: 'horizontal', storageKey: undefined, initial: 280, min: 160, minSecond: 200 },
);

const root = ref<HTMLElement | null>(null);
const dragging = ref(false);
const size: Ref<number> = props.storageKey ? usePersistentRef(`split:${props.storageKey}`, props.initial) : ref(props.initial);

const firstStyle = computed(() =>
  props.direction === 'horizontal' ? { width: `${size.value}px` } : { height: `${size.value}px` },
);

function startDrag(event: PointerEvent): void {
  const container = root.value;
  if (!container) return;
  event.preventDefault();

  const handle = event.currentTarget as HTMLElement;
  const rect = container.getBoundingClientRect();
  const horizontal = props.direction === 'horizontal';
  handle.setPointerCapture(event.pointerId);
  dragging.value = true;

  const onMove = (move: PointerEvent) => {
    const total = horizontal ? rect.width : rect.height;
    const position = horizontal ? move.clientX - rect.left : move.clientY - rect.top;
    const max = Math.max(props.min, total - props.minSecond);
    size.value = Math.round(Math.min(Math.max(position, props.min), max));
  };
  const onUp = () => {
    dragging.value = false;
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onUp);
  };

  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onUp);
}
</script>

<style scoped>
.split {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.split.vertical {
  flex-direction: column;
}
.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.first {
  flex: none;
}
.second {
  flex: 1;
}
.handle {
  position: relative;
  flex: none;
  z-index: 5;
  background: var(--border);
  transition: background 0.12s;
}
.horizontal > .handle {
  width: 1px;
  cursor: col-resize;
}
.vertical > .handle {
  height: 1px;
  cursor: row-resize;
}
.handle::after {
  content: '';
  position: absolute;
}
.horizontal > .handle::after {
  top: 0;
  bottom: 0;
  left: -3px;
  right: -3px;
}
.vertical > .handle::after {
  left: 0;
  right: 0;
  top: -3px;
  bottom: -3px;
}
.handle:hover,
.handle.dragging {
  background: var(--accent);
}
</style>
