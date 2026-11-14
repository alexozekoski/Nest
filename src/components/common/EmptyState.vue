<template>
  <div class="empty">
    <img v-if="showLogo" :src="logoUrl" alt="" class="logo" />
    <div v-else-if="icon" class="icon"><AppIcon :name="icon" :size="28" /></div>
    <h3>{{ title }}</h3>
    <p v-if="description">{{ description }}</p>
    <div v-if="$slots.default" class="actions">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
/** Centered placeholder for panels with nothing to show yet. */
import logoUrl from '@/assets/logo.svg';
import AppIcon from './AppIcon.vue';

withDefaults(defineProps<{ title: string; description?: string; icon?: string; showLogo?: boolean }>(), {
  description: '',
  icon: '',
  showLogo: false,
});
</script>

<style scoped>
.empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 32px;
  text-align: center;
}
.logo {
  width: 72px;
  height: 72px;
  margin-bottom: 10px;
  opacity: 0.9;
  filter: drop-shadow(0 10px 30px rgba(59, 130, 246, 0.25));
}
.icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  margin-bottom: 8px;
  border-radius: 16px;
  background: var(--accent-soft);
  color: var(--accent);
}
h3 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}
p {
  max-width: 380px;
  margin: 0;
  color: var(--text-muted);
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}
</style>
