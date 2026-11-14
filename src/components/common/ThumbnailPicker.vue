<template>
  <div class="thumbnail-picker">
    <div class="preview" :title="modelValue ? 'Custom icon' : 'Default icon'">
      <img v-if="modelValue" :src="modelValue" alt="" />
      <slot v-else />
    </div>
    <button type="button" class="btn btn-sm" :disabled="busy" @click="choose">
      <AppIcon name="folder" :size="13" />{{ modelValue ? 'Change…' : 'Choose image…' }}
    </button>
    <button v-if="modelValue" type="button" class="btn btn-ghost btn-sm" title="Use the default icon" @click="emit('update:modelValue', undefined)">
      <AppIcon name="x" :size="13" />Remove
    </button>
  </div>
</template>

<script setup lang="ts">
/**
 * Lets the user pick an image file to use as a small icon (connection or server thumbnail).
 * The image is converted to a 64 × 64 PNG before it is stored. The default slot is shown
 * when no image is set.
 */
import { ref } from 'vue';
import { api } from '@/api';
import { useToasts } from '@/composables/useToasts';
import { makeThumbnail } from '@/utils/image';
import AppIcon from './AppIcon.vue';

defineProps<{ modelValue?: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: string | undefined): void }>();

const toasts = useToasts();
const busy = ref(false);

async function choose(): Promise<void> {
  busy.value = true;
  try {
    const picked = await api.dialog.openImage('Choose an icon');
    if (picked) emit('update:modelValue', await makeThumbnail(picked.dataUrl));
  } catch (error) {
    toasts.error(error);
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.thumbnail-picker {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
}
.preview {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-sunken);
}
.preview img {
  width: 22px;
  height: 22px;
  object-fit: contain;
  border-radius: 4px;
}
</style>
