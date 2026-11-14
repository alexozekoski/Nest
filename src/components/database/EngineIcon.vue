<template>
  <img
    v-if="image"
    class="engine-icon engine-logo"
    :class="{ custom: Boolean(customLogo) }"
    :src="image"
    :width="size"
    :height="size"
    :alt="engine.label"
    :title="engine.label"
  />
  <svg
    v-else
    class="engine-icon"
    :width="size"
    :height="size"
    viewBox="0 0 20 20"
    role="img"
    :aria-label="engine.label"
  >
    <title>{{ engine.label }}</title>
    <!-- SQLite is a single file, so its tile is a page with a folded corner. -->
    <template v-if="type === 'sqlite'">
      <path d="M5 1.5h7.5l5 5V16a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 16V4A2.5 2.5 0 0 1 5 1.5z" :fill="engine.color" />
      <path d="M12.5 1.5V5a1.5 1.5 0 0 0 1.5 1.5h3.5z" fill="#0b0f14" fill-opacity="0.32" />
    </template>
    <rect v-else x="1.5" y="1.5" width="17" height="17" rx="4.5" :fill="engine.color" />
    <text
      x="10"
      :y="type === 'sqlite' ? 14.4 : 13.4"
      text-anchor="middle"
      font-size="8.4"
      font-weight="800"
      letter-spacing="-0.2"
      fill="#0b0f14"
    >
      {{ engine.short }}
    </text>
  </svg>
</template>

<script setup lang="ts">
/**
 * Small badge identifying a database engine: a colored tile with a two-letter monogram
 * (PG = PostgreSQL, MY = MySQL / MariaDB, SL = SQLite). Original artwork, not the engines'
 * official logos. If a logo image was added to `src/assets/engines/`, that image is shown.
 *
 * `customLogo` (the thumbnail chosen for a connection) takes precedence over both.
 */
import { computed } from 'vue';
import type { DatabaseType } from '@/shared/types';
import { ENGINE_LOGOS } from './engineLogos';
import { engineInfo } from './engines';

const props = withDefaults(defineProps<{ type: DatabaseType; size?: number; customLogo?: string }>(), { size: 16 });
const engine = computed(() => engineInfo(props.type));
const image = computed(() => props.customLogo || ENGINE_LOGOS[props.type]);
</script>

<style scoped>
.engine-logo {
  object-fit: contain;
}
.engine-logo.custom {
  border-radius: 4px;
}
.engine-icon {
  flex: none;
  display: inline-block;
  vertical-align: middle;
  font-family: var(--font-ui);
}
</style>
