<template>
  <img v-if="logo" class="server-icon custom" :src="logo" :width="size" :height="size" alt="" />
  <svg v-else class="server-icon" :width="size" :height="size" viewBox="0 0 20 20" aria-hidden="true">
    <rect x="1.5" y="1.5" width="17" height="17" rx="4.5" :fill="color || 'var(--accent)'" />
    <rect x="5" y="5.2" width="10" height="3.8" rx="1" fill="#0b0f14" fill-opacity="0.78" />
    <rect x="5" y="11" width="10" height="3.8" rx="1" fill="#0b0f14" fill-opacity="0.78" />
    <circle cx="6.9" cy="7.1" r="0.75" :fill="color || 'var(--accent)'" />
    <circle cx="6.9" cy="12.9" r="0.75" :fill="color || 'var(--accent)'" />
  </svg>
</template>

<script setup lang="ts">
/** Icon of an SSH server: the thumbnail chosen by the user, or a server badge in its color. */
withDefaults(defineProps<{ logo?: string; color?: string; size?: number }>(), { logo: undefined, color: undefined, size: 16 });
</script>

<style scoped>
.server-icon {
  flex: none;
  display: inline-block;
  vertical-align: middle;
}
.server-icon.custom {
  border-radius: 4px;
  object-fit: contain;
}
</style>
