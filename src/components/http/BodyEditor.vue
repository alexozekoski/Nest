<template>
  <div class="body-editor">
    <div class="modes">
      <label v-for="mode in BODY_MODES" :key="mode.value" class="mode" :class="{ active: modelValue.mode === mode.value }">
        <input type="radio" :value="mode.value" :checked="modelValue.mode === mode.value" @change="setMode(mode.value)" />
        {{ mode.label }}
      </label>
      <span class="spacer" />
      <button v-if="modelValue.mode === 'json'" class="btn btn-ghost btn-sm" title="Format JSON" @click="beautify">
        <AppIcon name="sparkles" :size="13" />Beautify
      </button>
    </div>

    <div v-if="ignoresBody && modelValue.mode !== 'none'" class="note">
      <AppIcon name="info" :size="13" /> {{ method }} requests are sent without a body.
    </div>

    <div v-if="method === 'QUERY' && modelValue.mode === 'none'" class="note">
      <AppIcon name="info" :size="13" /> QUERY requests send the query in the body: choose JSON, Text or another body type.
    </div>

    <div v-if="modelValue.mode === 'none'" class="empty faint">This request has no body.</div>

    <CodeEditor
      v-else-if="isRaw"
      :model-value="modelValue.raw"
      :language="language"
      :placeholder="placeholder"
      @update:model-value="patch({ raw: $event })"
      @run="emit('send')"
    />

    <KeyValueEditor
      v-else
      :model-value="modelValue.form"
      key-label="Field"
      :title="modelValue.mode === 'multipart' ? 'Sent as multipart/form-data (text fields)' : 'Sent as application/x-www-form-urlencoded'"
      @update:model-value="patch({ form: $event })"
    />
  </div>
</template>

<script setup lang="ts">
/** Request body editor: raw JSON / text / XML or form fields. */
import { computed } from 'vue';
import { useToasts } from '@/composables/useToasts';
import type { BodyMode, HttpMethod, RequestBody } from '@/shared/types';
import { prettyJson } from '@/utils/highlight';
import type { CodeLanguage } from '@/utils/highlight';
import AppIcon from '../common/AppIcon.vue';
import CodeEditor from '../common/CodeEditor.vue';
import { BODY_MODES } from './httpDefaults';
import KeyValueEditor from './KeyValueEditor.vue';

const props = defineProps<{ modelValue: RequestBody; method: HttpMethod }>();
const emit = defineEmits<{
  (e: 'update:modelValue', value: RequestBody): void;
  (e: 'send'): void;
}>();

const toasts = useToasts();

const isRaw = computed(() => ['json', 'text', 'xml'].includes(props.modelValue.mode));
const ignoresBody = computed(() => props.method === 'GET' || props.method === 'HEAD');
const language = computed<CodeLanguage>(() =>
  props.modelValue.mode === 'json' ? 'json' : props.modelValue.mode === 'xml' ? 'xml' : 'text',
);
const placeholder = computed(() => {
  if (props.modelValue.mode === 'json') return '{\n  "name": "Ada"\n}';
  if (props.modelValue.mode === 'xml') return '<user>\n  <name>Ada</name>\n</user>';
  return 'Request body';
});

function patch(changes: Partial<RequestBody>): void {
  emit('update:modelValue', { ...props.modelValue, ...changes });
}

function setMode(mode: BodyMode): void {
  patch({ mode });
}

function beautify(): void {
  const formatted = prettyJson(props.modelValue.raw);
  if (formatted === null) toasts.error('The body is not valid JSON.');
  else patch({ raw: formatted });
}
</script>

<style scoped>
.body-editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.modes {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-height: 38px;
  padding: 4px 10px;
}
.mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: 13px;
  color: var(--text-muted);
  font-size: var(--text-sm);
  cursor: pointer;
}
.mode input {
  display: none;
}
.mode:hover {
  color: var(--text);
}
.mode.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: rgba(251, 191, 36, 0.1);
  color: var(--warning);
  font-size: var(--text-sm);
}
.empty {
  padding: 24px;
  text-align: center;
}
</style>
