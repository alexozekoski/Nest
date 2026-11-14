<template>
  <div class="toasts" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="toast in toasts" :key="toast.id" class="toast" :class="toast.kind" @click="dismiss(toast.id)">
        <AppIcon :name="toast.kind === 'error' ? 'alert' : toast.kind === 'success' ? 'check' : 'info'" />
        <span class="text">{{ toast.message }}</span>
      </div>
    </TransitionGroup>
  </div>
</template>

<script setup lang="ts">
/** Shows notifications pushed with `useToasts()`. Click a toast to dismiss it. */
import { useToasts } from '@/composables/useToasts';
import AppIcon from './AppIcon.vue';

const { toasts, dismiss } = useToasts();
</script>

<style scoped>
.toasts {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 420px;
}
.toast {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--border-strong);
  border-left: 3px solid var(--info);
  border-radius: var(--radius);
  background: var(--panel-raised);
  box-shadow: var(--shadow);
  cursor: pointer;
}
.toast.success {
  border-left-color: var(--success);
}
.toast.success svg {
  color: var(--success);
}
.toast.error {
  border-left-color: var(--danger);
}
.toast.error svg {
  color: var(--danger);
}
.toast svg {
  margin-top: 2px;
  color: var(--info);
}
.text {
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.18s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(16px);
}
</style>
