<template>
  <section class="response">
    <div v-if="tab.sending" class="state">
      <span class="spinner" />
      <span>Sending request…</span>
      <button class="btn btn-sm" @click="emit('cancel')"><AppIcon name="stop" :size="12" />Cancel</button>
    </div>

    <template v-else-if="tab.error">
      <div class="status-bar">
        <span class="status status-error">Error</span>
      </div>
      <div class="error-box">{{ tab.error }}</div>
    </template>

    <template v-else-if="response">
      <div class="status-bar">
        <span class="status" :class="statusClass(response.status)">{{ response.status }} {{ response.statusText }}</span>
        <span class="metric" title="Time"><AppIcon name="clock" :size="12" />{{ formatDuration(response.durationMs) }}</span>
        <span class="metric" title="Body size">{{ formatBytes(response.sizeBytes) }}</span>
        <span v-if="response.redirected" class="metric redirect" :title="response.url">redirected</span>
        <span class="spacer" />
        <button class="btn btn-ghost btn-sm" title="Copy body" :disabled="response.bodyEncoding !== 'utf8'" @click="copyBody">
          <AppIcon name="copy" :size="13" />Copy
        </button>
      </div>

      <div class="subtabs">
        <button class="subtab" :class="{ active: section === 'body' }" @click="section = 'body'">Body</button>
        <button class="subtab" :class="{ active: section === 'headers' }" @click="section = 'headers'">
          Headers <span class="badge">{{ response.headers.length }}</span>
        </button>
        <span class="spacer" />
        <div v-if="section === 'body' && kind !== 'image' && kind !== 'binary'" class="view-switch">
          <button v-for="mode in viewModes" :key="mode" class="view" :class="{ active: view === mode }" @click="view = mode">
            {{ mode === 'pretty' ? 'Pretty' : mode === 'raw' ? 'Raw' : 'Preview' }}
          </button>
        </div>
      </div>

      <div class="content">
        <template v-if="section === 'body'">
          <div v-if="kind === 'image'" class="image-preview">
            <img :src="`data:${response.contentType};base64,${response.body}`" alt="Response image" />
          </div>
          <div v-else-if="kind === 'binary'" class="binary faint">
            Binary response ({{ response.contentType || 'unknown type' }}, {{ formatBytes(response.sizeBytes) }}).
          </div>
          <iframe
            v-else-if="view === 'preview'"
            class="html-preview"
            sandbox=""
            :srcdoc="response.body"
            title="HTML preview"
          />
          <div v-else-if="!response.body" class="binary faint">Empty body.</div>
          <CodeViewer v-else :code="displayedBody" :language="view === 'pretty' ? language : 'text'" />
        </template>

        <table v-else class="headers">
          <tbody>
            <tr v-for="([name, value], index) in response.headers" :key="index">
              <td class="name">{{ name }}</td>
              <td class="value">{{ value }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <div v-else class="state empty">
      <AppIcon name="send" :size="26" />
      <p>Enter a URL and press <strong>Send</strong> to see the response.</p>
      <p class="faint">Ctrl+Enter sends · Ctrl+S saves the request</p>
    </div>
  </section>
</template>

<script setup lang="ts">
/** Shows status, timing, size, formatted body (JSON / XML / HTML / images) and headers. */
import { computed, ref, watch } from 'vue';
import type { RequestTab } from '@/composables/useRequests';
import { useToasts } from '@/composables/useToasts';
import { formatBytes, formatDuration } from '@/utils/format';
import { prettyJson, prettyXml } from '@/utils/highlight';
import type { CodeLanguage } from '@/utils/highlight';
import AppIcon from '../common/AppIcon.vue';
import CodeViewer from '../common/CodeViewer.vue';
import { statusClass } from './httpDefaults';

/** XML/HTML bigger than this is shown raw: formatting it would freeze the UI. */
const PRETTY_XML_LIMIT = 1_000_000;

type BodyKind = 'json' | 'xml' | 'html' | 'text' | 'image' | 'binary';
type ViewMode = 'pretty' | 'raw' | 'preview';

const props = defineProps<{ tab: RequestTab }>();
const emit = defineEmits<{ (e: 'cancel'): void }>();
const toasts = useToasts();

const section = ref<'body' | 'headers'>('body');
const view = ref<ViewMode>('pretty');
const response = computed(() => props.tab.response);

const kind = computed<BodyKind>(() => {
  const res = response.value;
  if (!res) return 'text';
  const type = res.contentType.toLowerCase();
  if (res.bodyEncoding === 'base64') return type.startsWith('image/') ? 'image' : 'binary';
  if (type.includes('json')) return 'json';
  if (type.includes('html')) return 'html';
  if (type.includes('xml')) return 'xml';
  const start = res.body.trimStart()[0];
  if ((start === '{' || start === '[') && prettyJson(res.body) !== null) return 'json';
  if (start === '<') return 'xml';
  return 'text';
});

const viewModes = computed<ViewMode[]>(() => (kind.value === 'html' ? ['pretty', 'raw', 'preview'] : ['pretty', 'raw']));
const language = computed<CodeLanguage>(() =>
  kind.value === 'json' ? 'json' : kind.value === 'xml' || kind.value === 'html' ? 'xml' : 'text',
);

const prettyBody = computed(() => {
  const res = response.value;
  if (!res) return '';
  if (kind.value === 'json') return prettyJson(res.body) ?? res.body;
  if ((kind.value === 'xml' || kind.value === 'html') && res.body.length < PRETTY_XML_LIMIT) return prettyXml(res.body);
  return res.body;
});

const displayedBody = computed(() => (view.value === 'pretty' ? prettyBody.value : (response.value?.body ?? '')));

// A new response starts on the body tab; "Preview" only exists for HTML.
watch(response, () => {
  section.value = 'body';
  if (!viewModes.value.includes(view.value)) view.value = 'pretty';
});

async function copyBody(): Promise<void> {
  await navigator.clipboard.writeText(displayedBody.value);
  toasts.info('Response body copied');
}
</script>

<style scoped>
.response {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--bg);
}
.status-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 38px;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}
.status {
  padding: 2px 9px;
  border-radius: 10px;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: 700;
}
.status-1xx,
.status-3xx {
  background: rgba(96, 165, 250, 0.15);
  color: var(--info);
}
.status-2xx {
  background: rgba(52, 211, 153, 0.15);
  color: var(--success);
}
.status-4xx {
  background: rgba(251, 191, 36, 0.15);
  color: var(--warning);
}
.status-5xx,
.status-error {
  background: var(--danger-soft);
  color: var(--danger);
}
.metric {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
.redirect {
  color: var(--info);
}
.view-switch {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  margin: 4px 0;
  border-radius: var(--radius);
  background: var(--bg-sunken);
}
.view {
  height: 22px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  font-size: var(--text-sm);
  cursor: pointer;
}
.view.active {
  background: var(--panel-raised);
  color: var(--text);
}
.content {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.image-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding: 20px;
  background: repeating-conic-gradient(#151b23 0% 25%, #11161d 0% 50%) 50% / 20px 20px;
}
.image-preview img {
  max-width: 100%;
  max-height: 100%;
}
.html-preview {
  width: 100%;
  height: 100%;
  border: none;
  background: #fff;
}
.binary {
  padding: 24px;
  text-align: center;
}
.headers {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-mono);
  font-size: 12.5px;
}
.headers td {
  padding: 7px 14px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  user-select: text;
}
.headers .name {
  width: 30%;
  color: var(--tok-key, #82aaff);
  font-weight: 600;
  white-space: nowrap;
}
.headers .value {
  word-break: break-all;
}
.state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  flex: 1;
}
.state.empty {
  flex-direction: column;
  gap: 6px;
  color: var(--text-muted);
}
.state.empty svg {
  margin-bottom: 6px;
  color: var(--accent);
}
.state p {
  margin: 0;
}
</style>
