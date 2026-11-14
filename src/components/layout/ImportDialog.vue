<template>
  <BaseModal title="Import" :width="500" @close="emit('close')">
    <!-- Step 2 for .nest files exported with a password of their own. -->
    <form v-if="nestFile" class="nest-step" @submit.prevent="importNest">
      <div class="nest-file">
        <AppIcon name="lock" :size="18" />
        <span class="nest-name">{{ nestFile.name }}</span>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="resetNest">Choose another file</button>
      </div>
      <label class="field">
        <span>Password of this file</span>
        <input
          ref="passwordInput"
          v-model="password"
          class="input"
          type="password"
          autocomplete="off"
          placeholder="This file was exported with a password"
        />
      </label>
      <p class="faint hint-text">Items with the same id are replaced; the others are added.</p>
      <div v-if="error" class="error-box">{{ error }}</div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
        <button type="submit" class="btn btn-primary" :disabled="!password || busy">
          <span v-if="busy" class="spinner small" />Import
        </button>
      </div>
    </form>

    <template v-else>
      <div
        class="drop-zone"
        :class="{ over: dragDepth > 0, busy }"
        role="button"
        tabindex="0"
        aria-label="Choose a file to import"
        @click="chooseFile"
        @keydown.enter.prevent="chooseFile"
        @keydown.space.prevent="chooseFile"
        @dragenter.prevent="dragDepth++"
        @dragover.prevent
        @dragleave="dragDepth = Math.max(0, dragDepth - 1)"
        @drop.prevent="onDrop"
      >
        <span v-if="busy" class="spinner" />
        <AppIcon v-else name="download" :size="30" :stroke-width="1.6" />
        <strong>Drop a file here</strong>
        <span class="muted">or <span class="link">choose a file</span></span>
        <span class="faint hint">Nest export (.nest), Postman collection or Nest JSON</span>
      </div>
      <div v-if="error" class="error-box">{{ error }}</div>
    </template>
    <input ref="fileInput" type="file" accept=".nest,.json,application/json" hidden @change="onFileChosen" />
  </BaseModal>
</template>

<script setup lang="ts">
/**
 * Import from a file, dropped or chosen:
 *  - `.nest` exports (HTTP, Database and SSH, encrypted): imported at once, or after asking for
 *    the password when the file was exported with one;
 *  - Postman collections and Nest JSON (requests, collections, connections).
 */
import { nextTick, ref } from 'vue';
import { useImports } from '@/composables/useImports';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';

const emit = defineEmits<{ (e: 'close'): void }>();

const imports = useImports();
const fileInput = ref<HTMLInputElement | null>(null);
const passwordInput = ref<HTMLInputElement | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
/** dragenter / dragleave also fire for child elements, so the nesting depth is counted. */
const dragDepth = ref(0);
/** A .nest file waiting for its password. */
const nestFile = ref<{ name: string; text: string } | null>(null);
const password = ref('');

function chooseFile(): void {
  if (!busy.value) fileInput.value?.click();
}

async function onFileChosen(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // choosing the same file again still triggers "change"
  if (file) await importFile(file);
}

async function onDrop(event: DragEvent): Promise<void> {
  dragDepth.value = 0;
  const file = event.dataTransfer?.files[0];
  if (file) await importFile(file);
}

/** `.nest` files are recognised by their extension or by their content. */
function isNestExport(name: string, text: string): boolean {
  return name.toLowerCase().endsWith('.nest') || /^\s*\{\s*"format"\s*:\s*"nest-export"/.test(text);
}

/** `true` for .nest files exported with a password of their own (the others need none). */
function needsPassword(text: string): boolean {
  try {
    return JSON.parse(text).protection === 'password';
  } catch {
    return false;
  }
}

async function importFile(file: File): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    const text = await file.text();
    if (isNestExport(file.name, text)) {
      if (!needsPassword(text)) {
        await imports.importNest(text, null, file.name);
        emit('close');
        return;
      }
      nestFile.value = { name: file.name, text };
      password.value = '';
      void nextTick(() => passwordInput.value?.focus());
      return;
    }
    await imports.importText(text, file.name);
    emit('close');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function importNest(): Promise<void> {
  if (!nestFile.value || !password.value || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await imports.importNest(nestFile.value.text, password.value, nestFile.value.name);
    emit('close');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    void nextTick(() => passwordInput.value?.select());
  } finally {
    busy.value = false;
  }
}

function resetNest(): void {
  nestFile.value = null;
  password.value = '';
  error.value = null;
}
</script>

<style scoped>
.drop-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 210px;
  padding: 24px;
  border: 2px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--bg-sunken);
  color: var(--text-muted);
  text-align: center;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s, color 0.12s;
}
.drop-zone:hover,
.drop-zone:focus-visible {
  border-color: var(--accent);
  outline: none;
  color: var(--text);
}
.drop-zone.over {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.drop-zone.busy {
  cursor: progress;
}
.drop-zone strong {
  margin-top: 6px;
  color: var(--text);
  font-size: 15px;
}
.link {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.hint {
  margin-top: 6px;
  font-size: var(--text-xs);
}
.error-box {
  margin-top: 12px;
  white-space: pre-wrap;
}
.nest-step {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.nest-step .error-box {
  margin-top: 0;
}
.nest-file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-sunken);
}
.nest-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--text-sm);
}
.hint-text {
  margin: -4px 0 0;
  font-size: var(--text-xs);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
