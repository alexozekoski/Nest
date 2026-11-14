<template>
  <div class="code-viewer">
    <pre class="gutter" aria-hidden="true">{{ lineNumbers }}</pre>
    <pre class="code"><code v-html="html" /></pre>
  </div>
</template>

<script setup lang="ts">
/** Read-only, selectable code block with line numbers and syntax colors. */
import { computed } from 'vue';
import { escapeHtml, highlight } from '@/utils/highlight';
import type { CodeLanguage } from '@/utils/highlight';

const HIGHLIGHT_LIMIT = 500_000;

const props = withDefaults(defineProps<{ code: string; language?: CodeLanguage }>(), { language: 'text' });

const lineNumbers = computed(() => {
  const count = props.code.split('\n').length;
  return Array.from({ length: count }, (_, i) => i + 1).join('\n');
});

const html = computed(() =>
  props.code.length > HIGHLIGHT_LIMIT ? escapeHtml(props.code) : highlight(props.code, props.language),
);
</script>

<style scoped>
.code-viewer {
  display: flex;
  align-items: flex-start;
  min-height: 100%;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 19px;
}
.gutter,
.code {
  margin: 0;
  padding: 10px 0;
  font: inherit;
}
.gutter {
  position: sticky;
  left: 0;
  flex: none;
  min-width: 46px;
  min-height: 100%;
  padding-left: 8px;
  padding-right: 10px;
  border-right: 1px solid var(--border);
  background: var(--bg-sunken);
  color: var(--text-faint);
  text-align: right;
  user-select: none;
}
.code {
  flex: 1;
  padding-left: 12px;
  padding-right: 12px;
  white-space: pre;
  user-select: text;
}
.code code {
  font: inherit;
}
</style>
