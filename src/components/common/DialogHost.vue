<template>
  <BaseModal v-if="dialog" :title="dialog.title" :width="440" @close="cancel">
    <p v-if="dialog.message" class="message">{{ dialog.message }}</p>
    <div v-if="dialog.kind === 'prompt'" class="field">
      <label v-if="dialog.label" for="dialog-prompt-input">{{ dialog.label }}</label>
      <input
        id="dialog-prompt-input"
        ref="input"
        v-model="value"
        class="input"
        :placeholder="dialog.placeholder"
        @keydown.enter.prevent="confirm"
      />
    </div>
    <template #footer>
      <button class="btn" @click="cancel">Cancel</button>
      <button
        ref="confirmButton"
        class="btn"
        :class="dialog.kind === 'confirm' && dialog.danger ? 'btn-danger' : 'btn-primary'"
        @click="confirm"
      >
        {{ dialog.confirmLabel ?? (dialog.kind === 'confirm' ? 'Confirm' : 'OK') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
/**
 * Renders the confirm / prompt dialogs requested through `useDialogs()`.
 */
import { computed, nextTick, ref, watch } from 'vue';
import { useDialogs } from '@/composables/useDialogs';
import BaseModal from './BaseModal.vue';

const { active, close } = useDialogs();
const dialog = computed(() => active.value);
const value = ref('');
const input = ref<HTMLInputElement | null>(null);
const confirmButton = ref<HTMLButtonElement | null>(null);

watch(active, async (current) => {
  if (!current) return;
  value.value = current.kind === 'prompt' ? (current.value ?? '') : '';
  await nextTick();
  if (current.kind === 'prompt') {
    input.value?.focus();
    input.value?.select();
  } else {
    confirmButton.value?.focus();
  }
});

function confirm(): void {
  const current = active.value;
  if (!current) return;
  close();
  if (current.kind === 'confirm') current.resolve(true);
  else current.resolve(value.value.trim() ? value.value.trim() : null);
}

function cancel(): void {
  const current = active.value;
  if (!current) return;
  close();
  if (current.kind === 'confirm') current.resolve(false);
  else current.resolve(null);
}
</script>

<style scoped>
.message {
  margin: 0 0 14px;
  color: var(--text-muted);
  white-space: pre-wrap;
}
</style>
