<template>
  <div class="request-editor">
    <div class="title-row">
      <input v-model="draft.name" class="name-input" spellcheck="false" placeholder="Request name" />
      <span v-if="dirty" class="unsaved">Unsaved</span>
      <span class="spacer" />
      <button class="btn btn-ghost btn-sm" title="Copy as cURL command" @click="copyCurl"><AppIcon name="terminal" :size="13" />cURL</button>
      <button class="btn btn-sm" :disabled="!dirty" title="Save (Ctrl+S)" @click="save"><AppIcon name="save" :size="13" />Save</button>
    </div>

    <div class="url-row">
      <select v-model="draft.method" class="method-select method" :class="`method-${draft.method}`" title="HTTP method">
        <option v-for="method in HTTP_METHODS" :key="method" :value="method">{{ method }}</option>
      </select>
      <input
        class="url-input mono"
        :value="draft.url"
        placeholder="https://api.example.com/users?page=1"
        spellcheck="false"
        @input="onUrlInput"
        @keydown.enter.prevent="send"
      />
      <button v-if="!tab.sending" class="btn btn-primary send" title="Send (Ctrl+Enter)" @click="send">
        <AppIcon name="send" :size="14" />Send
      </button>
      <button v-else class="btn btn-danger send" @click="cancel"><AppIcon name="stop" :size="12" />Cancel</button>
    </div>

    <SplitPane direction="vertical" storage-key="http-request" :initial="250" :min="110" :min-second="140">
      <template #first>
        <div class="config">
          <div class="subtabs">
            <button v-for="item in sections" :key="item.value" class="subtab" :class="{ active: section === item.value }" @click="section = item.value">
              {{ item.label }}
              <span v-if="item.count" class="badge">{{ item.count }}</span>
              <span v-if="item.note" class="note">{{ item.note }}</span>
            </button>
          </div>

          <div class="section-body">
            <KeyValueEditor
              v-if="section === 'params'"
              :model-value="draft.params"
              title="Query parameters (kept in sync with the URL)"
              key-label="Parameter"
              @update:model-value="onParamsChange"
            />
            <KeyValueEditor
              v-else-if="section === 'headers'"
              v-model="draft.headers"
              title="Request headers"
              key-label="Header"
              :key-suggestions="HEADER_SUGGESTIONS"
            />
            <BodyEditor v-else-if="section === 'body'" v-model="draft.body" :method="draft.method" @send="send" />
            <AuthEditor v-else-if="section === 'auth'" v-model="draft.auth" />
            <div v-else class="settings">
              <div class="field">
                <label for="req-timeout">Timeout (ms)</label>
                <input id="req-timeout" v-model.number="draft.settings.timeoutMs" class="input" type="number" min="0" step="1000" />
                <span class="field-hint">0 disables the timeout.</span>
              </div>
              <label class="checkbox">
                <input v-model="draft.settings.followRedirects" type="checkbox" />
                Follow redirects automatically
              </label>
            </div>
          </div>
        </div>
      </template>
      <template #second>
        <ResponseViewer :tab="tab" @cancel="cancel" />
      </template>
    </SplitPane>
  </div>
</template>

<script setup lang="ts">
/** Editor for one request: name, method + URL, params / headers / body / auth / settings, response. */
import { computed, ref } from 'vue';
import { useRequests } from '@/composables/useRequests';
import type { RequestTab } from '@/composables/useRequests';
import { useToasts } from '@/composables/useToasts';
import type { KeyValuePair } from '@/shared/types';
import { toCurl } from '@/utils/curl';
import { inputValue } from '@/utils/dom';
import { createId } from '@/utils/id';
import { parseQuery, splitUrl, withQuery } from '@/utils/url';
import AppIcon from '../common/AppIcon.vue';
import SplitPane from '../common/SplitPane.vue';
import AuthEditor from './AuthEditor.vue';
import BodyEditor from './BodyEditor.vue';
import { HEADER_SUGGESTIONS, HTTP_METHODS } from './httpDefaults';
import KeyValueEditor from './KeyValueEditor.vue';
import ResponseViewer from './ResponseViewer.vue';

type Section = 'params' | 'headers' | 'body' | 'auth' | 'settings';

const props = defineProps<{ tab: RequestTab }>();

const requests = useRequests();
const toasts = useToasts();
const section = ref<Section>('params');

/** The draft is reactive state owned by the tab; the editor edits it in place. */
const draft = computed(() => props.tab.draft);
const dirty = computed(() => requests.isDirty(props.tab));

const sections = computed(() => {
  const enabled = (pairs: KeyValuePair[]) => pairs.filter((p) => p.enabled && p.key.trim()).length;
  const d = draft.value;
  return [
    { value: 'params' as Section, label: 'Params', count: enabled(d.params), note: '' },
    { value: 'headers' as Section, label: 'Headers', count: enabled(d.headers), note: '' },
    { value: 'body' as Section, label: 'Body', count: 0, note: d.body.mode === 'none' ? '' : d.body.mode },
    { value: 'auth' as Section, label: 'Auth', count: 0, note: d.auth.type === 'none' ? '' : d.auth.type },
    { value: 'settings' as Section, label: 'Settings', count: 0, note: '' },
  ];
});

/** URL typed → rebuild the enabled params from its query string (disabled ones are kept). */
function onUrlInput(event: Event): void {
  const url = inputValue(event);
  const d = draft.value;
  d.url = url;
  const parsed = parseQuery(splitUrl(url).query);
  const enabled = d.params.filter((p) => p.enabled);
  const disabled = d.params.filter((p) => !p.enabled);
  d.params = [
    ...parsed.map((p, i) => ({ id: enabled[i]?.id ?? createId(), key: p.key, value: p.value, enabled: true })),
    ...disabled,
  ];
}

/** Params table edited → rewrite the URL's query string. */
function onParamsChange(params: KeyValuePair[]): void {
  const d = draft.value;
  d.params = params;
  d.url = withQuery(
    d.url,
    params.filter((p) => p.enabled && p.key.trim()),
  );
}

function send(): void {
  void requests.send(props.tab.id);
}

function cancel(): void {
  void requests.cancel(props.tab.id);
}

async function save(): Promise<void> {
  try {
    await requests.saveTab(props.tab.id);
    toasts.success('Request saved');
  } catch (error) {
    toasts.error(error);
  }
}

async function copyCurl(): Promise<void> {
  await navigator.clipboard.writeText(toCurl(draft.value));
  toasts.info('cURL command copied');
}

defineExpose({ save, send });
</script>

<style scoped>
.request-editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px 4px 14px;
}
.name-input {
  min-width: 120px;
  max-width: 520px;
  flex: 0 1 auto;
  height: 28px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  font-size: var(--text-lg);
  font-weight: 600;
  user-select: text;
}
.name-input:hover {
  border-color: var(--border);
}
.name-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--bg-sunken);
}
.unsaved {
  padding: 1px 7px;
  border-radius: 9px;
  background: rgba(251, 191, 36, 0.12);
  color: var(--warning);
  font-size: var(--text-xs);
  font-weight: 600;
}
.url-row {
  display: flex;
  gap: 0;
  padding: 6px 14px 12px;
}
.method-select {
  width: 112px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-right: none;
  border-radius: var(--radius) 0 0 var(--radius);
  background: var(--panel-raised);
  font-size: 13px;
  cursor: pointer;
  appearance: none;
}
.method-select:focus {
  outline: none;
  border-color: var(--accent);
}
.method-select option {
  background: var(--panel);
}
.url-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 0 var(--radius) var(--radius) 0;
  background: var(--bg-sunken);
  font-size: 13px;
  user-select: text;
}
.url-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.send {
  height: 36px;
  min-width: 96px;
  margin-left: 8px;
}
.config {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.note {
  color: var(--text-faint);
  font-size: var(--text-xs);
  font-weight: 400;
}
.section-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.settings {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 320px;
  padding: 14px 16px;
}
</style>
