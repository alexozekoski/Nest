<template>
  <Teleport to="body">
    <div class="backdrop" @mousedown.self="emit('close')">
      <div class="modal" role="dialog" aria-modal="true" :style="{ width: `${width}px` }">
        <header class="modal-header">
          <h2>{{ title }}</h2>
          <button class="btn btn-ghost btn-icon btn-sm" title="Close" @click="emit('close')">
            <AppIcon name="x" />
          </button>
        </header>
        <div class="modal-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="modal-footer">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * Generic modal window. Closes on Escape and on a click outside the dialog.
 */
import { onBeforeUnmount, onMounted } from 'vue';
import AppIcon from './AppIcon.vue';
import { popModal, pushModal } from './modalStack';

withDefaults(defineProps<{ title: string; width?: number }>(), { width: 480 });
const emit = defineEmits<{ (e: 'close'): void }>();

// Only the top-most modal reacts to Escape when dialogs are stacked.
let token = 0;
onMounted(() => {
  token = pushModal(() => emit('close'));
});
onBeforeUnmount(() => popModal(token));
</script>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(3, 6, 10, 0.62);
  backdrop-filter: blur(2px);
  animation: fade 0.12s ease-out;
}
.modal {
  display: flex;
  flex-direction: column;
  max-width: 100%;
  max-height: 100%;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--panel);
  box-shadow: var(--shadow);
  animation: rise 0.14s ease-out;
}
.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px 20px;
}
.modal-header h2 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
.modal-body {
  padding: 6px 20px 18px;
  overflow: auto;
}
.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border);
}
@keyframes fade {
  from {
    opacity: 0;
  }
}
@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.99);
  }
}
</style>
