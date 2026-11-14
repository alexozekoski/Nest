<template>
  <div class="result-grid">
    <div class="grid-wrap">
      <table class="grid">
        <thead>
          <tr>
            <th class="rownum">#</th>
            <th v-for="(column, c) in columns" :key="`${c}-${column}`">{{ column }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in visibleRows" :key="r">
            <td class="rownum">{{ r + 1 }}</td>
            <td
              v-for="(value, c) in row"
              :key="c"
              :class="`cell-${describeCell(value).kind}`"
              :title="tooltip(value)"
              @dblclick="copy(value)"
            >
              {{ describeCell(value).text }}
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="rows.length > visibleCount" class="more">
        <button class="btn btn-sm" @click="visibleCount += PAGE">Show {{ Math.min(PAGE, rows.length - visibleCount) }} more rows</button>
        <span class="faint">{{ visibleCount }} of {{ rows.length }} shown</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** Read-only grid for SQL editor results. Rows are rendered in chunks to stay responsive. */
import { computed, ref, watch } from 'vue';
import { useToasts } from '@/composables/useToasts';
import { describeCell } from '@/utils/format';

const PAGE = 500;

const props = defineProps<{ columns: string[]; rows: unknown[][] }>();
const toasts = useToasts();
const visibleCount = ref(PAGE);

watch(
  () => props.rows,
  () => {
    visibleCount.value = PAGE;
  },
);

const visibleRows = computed(() => props.rows.slice(0, visibleCount.value));

function tooltip(value: unknown): string | undefined {
  const text = describeCell(value).text;
  return text.length > 40 ? `${text.slice(0, 2000)}\n\nDouble-click to copy` : 'Double-click to copy';
}

async function copy(value: unknown): Promise<void> {
  await navigator.clipboard.writeText(value === null || value === undefined ? '' : describeCell(value).text);
  toasts.info('Value copied');
}
</script>

<style scoped>
.result-grid {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.more {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
}
</style>
