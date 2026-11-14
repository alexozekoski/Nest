<template>
  <BaseModal :title="isEdit ? 'Edit connection' : 'New connection'" :width="560" @close="emit('close')">
    <form class="form" @submit.prevent="save">
      <div class="engines" role="radiogroup" aria-label="Database type">
        <button
          v-for="engine in ENGINES"
          :key="engine.type"
          type="button"
          class="engine"
          :class="{ active: form.type === engine.type }"
          role="radio"
          :aria-checked="form.type === engine.type"
          @click="selectEngine(engine.type)"
        >
          <EngineIcon :type="engine.type" :size="22" />
          <span>{{ engine.label }}</span>
        </button>
      </div>

      <div class="row">
        <div class="field grow">
          <label for="conn-name">Name</label>
          <input id="conn-name" v-model="form.name" class="input" :placeholder="suggestedName" />
        </div>
        <div class="field">
          <span class="field-label">Color</span>
          <div class="swatches">
            <button
              v-for="color in CONNECTION_COLORS"
              :key="color"
              type="button"
              class="swatch"
              :class="{ active: form.color === color }"
              :style="{ background: color }"
              :title="color"
              @click="form.color = color"
            />
          </div>
        </div>
      </div>

      <div class="field">
        <span class="field-label">Icon <span class="faint">(optional, shown in the connection list)</span></span>
        <ThumbnailPicker v-model="form.logo">
          <EngineIcon :type="form.type" :size="20" />
        </ThumbnailPicker>
      </div>

      <template v-if="form.type === 'sqlite'">
        <div class="field">
          <label for="conn-file">Database file</label>
          <div class="file-row">
            <input id="conn-file" v-model="form.filePath" class="input mono" placeholder="C:\data\app.db" />
            <button type="button" class="btn" @click="browseFile"><AppIcon name="folder" />Open…</button>
            <button type="button" class="btn" @click="createFile"><AppIcon name="plus" />New…</button>
          </div>
          <span class="field-hint">A missing file is created as a new, empty database when you connect.</span>
        </div>
      </template>

      <template v-else>
        <div class="row">
          <div class="field grow">
            <label for="conn-host">Host</label>
            <input id="conn-host" v-model="form.host" class="input" placeholder="localhost" />
          </div>
          <div class="field port">
            <label for="conn-port">Port</label>
            <input id="conn-port" v-model.number="form.port" class="input" type="number" min="1" max="65535" />
          </div>
        </div>
        <div class="field">
          <label for="conn-db">Database</label>
          <input
            id="conn-db"
            v-model="form.database"
            class="input"
            :placeholder="form.type === 'postgres' ? 'postgres' : 'optional'"
          />
        </div>
        <div class="row">
          <div class="field grow">
            <label for="conn-user">User</label>
            <input id="conn-user" v-model="form.user" class="input" autocomplete="off" />
          </div>
          <div class="field grow">
            <label for="conn-password">Password</label>
            <div class="password">
              <input
                id="conn-password"
                v-model="form.password"
                class="input"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="new-password"
              />
              <button
                type="button"
                class="btn btn-ghost btn-icon btn-sm reveal"
                :title="showPassword ? 'Hide password' : 'Show password'"
                @click="showPassword = !showPassword"
              >
                <AppIcon :name="showPassword ? 'lock' : 'view'" :size="14" />
              </button>
            </div>
          </div>
        </div>
        <label class="checkbox">
          <input v-model="form.ssl" type="checkbox" />
          Use SSL/TLS (certificate is not verified)
        </label>
        <p class="field-hint">Saved connections, passwords included, are encrypted with your operating system keychain.</p>
      </template>

      <div v-if="testResult" class="test-result" :class="testResult.ok ? 'ok' : 'fail'">
        <AppIcon :name="testResult.ok ? 'check' : 'alert'" />
        <span>{{ testResult.message }}</span>
      </div>
      <button type="submit" hidden />
    </form>

    <template #footer>
      <button class="btn test" :disabled="testing" @click="test">
        <span v-if="testing" class="spinner" />
        <AppIcon v-else name="plug" />
        Test connection
      </button>
      <span class="spacer" />
      <button class="btn" @click="emit('close')">Cancel</button>
      <button class="btn btn-primary" :disabled="saving" @click="save">
        <AppIcon name="save" />
        {{ isEdit ? 'Save' : 'Create' }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
/**
 * Create / edit a database connection: engine, credentials or SQLite file,
 * with a "Test connection" button that opens a throw-away session.
 */
import { computed, reactive, ref } from 'vue';
import { api } from '@/api';
import { useConnections } from '@/composables/useConnections';
import { useToasts } from '@/composables/useToasts';
import type { ConnectionConfig, DatabaseType } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';
import ThumbnailPicker from '../common/ThumbnailPicker.vue';
import EngineIcon from './EngineIcon.vue';
import { CONNECTION_COLORS, ENGINES, SQLITE_FILTERS, engineInfo } from './engines';

const props = defineProps<{ connection?: ConnectionConfig | null }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', connection: ConnectionConfig, isNew: boolean): void;
}>();

const { save: saveConnection } = useConnections();
const toasts = useToasts();
const isEdit = computed(() => Boolean(props.connection?.id));

const form = reactive<ConnectionConfig>(
  props.connection
    ? { ...props.connection }
    : {
        id: '',
        name: '',
        type: 'postgres',
        color: CONNECTION_COLORS[1],
        host: 'localhost',
        port: 5432,
        user: '',
        password: '',
        database: '',
        ssl: false,
        filePath: '',
        createdAt: '',
        updatedAt: '',
      },
);

const showPassword = ref(false);
const testing = ref(false);
const saving = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);

const suggestedName = computed(() => {
  if (form.type === 'sqlite') {
    const file = form.filePath?.split(/[\\/]/).pop();
    return file || 'SQLite database';
  }
  const db = form.database ? `/${form.database}` : '';
  return `${form.host || 'localhost'}${db}`;
});

function selectEngine(type: DatabaseType): void {
  const previous = engineInfo(form.type);
  form.type = type;
  const next = engineInfo(type);
  // Swap the port only if the user kept the previous engine's default.
  if (!form.port || form.port === previous.defaultPort) form.port = next.defaultPort;
  testResult.value = null;
}

async function browseFile(): Promise<void> {
  const path = await api.dialog.openFile({ title: 'Open SQLite database', filters: SQLITE_FILTERS });
  if (path) form.filePath = path;
}

async function createFile(): Promise<void> {
  const path = await api.dialog.saveFile({
    title: 'Create SQLite database',
    defaultPath: 'database.db',
    filters: SQLITE_FILTERS,
  });
  if (path) form.filePath = path;
}

/** Builds the config to save, dropping fields that do not apply to the engine. */
function toConfig(): ConnectionConfig {
  const base: ConnectionConfig = {
    id: form.id,
    name: form.name.trim() || suggestedName.value,
    type: form.type,
    color: form.color,
    logo: form.logo,
    createdAt: form.createdAt,
    updatedAt: form.updatedAt,
  };
  if (form.type === 'sqlite') return { ...base, filePath: form.filePath?.trim() };
  return {
    ...base,
    host: form.host?.trim() || 'localhost',
    port: Number(form.port) || engineInfo(form.type).defaultPort,
    user: form.user?.trim(),
    password: form.password,
    database: form.database?.trim(),
    ssl: Boolean(form.ssl),
  };
}

function validate(): string | null {
  if (form.type === 'sqlite' && !form.filePath?.trim()) return 'Choose a database file.';
  if (form.type !== 'sqlite' && form.port && (form.port < 1 || form.port > 65535)) return 'Port must be 1–65535.';
  return null;
}

async function test(): Promise<void> {
  const problem = validate();
  if (problem) {
    testResult.value = { ok: false, message: problem };
    return;
  }
  testing.value = true;
  testResult.value = null;
  try {
    const version = await api.connections.test(toConfig());
    testResult.value = { ok: true, message: `Connected: ${version}` };
  } catch (error) {
    testResult.value = { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally {
    testing.value = false;
  }
}

async function save(): Promise<void> {
  const problem = validate();
  if (problem) {
    testResult.value = { ok: false, message: problem };
    return;
  }
  saving.value = true;
  try {
    const saved = await saveConnection(toConfig());
    emit('saved', saved, !isEdit.value);
    emit('close');
  } catch (error) {
    toasts.error(error);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.engines {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.engine {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 46px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-sunken);
  color: var(--text-muted);
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.engine:hover {
  color: var(--text);
}
.engine.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}

.row {
  display: flex;
  gap: 12px;
}
.grow {
  flex: 1;
}
.port {
  width: 110px;
}
.swatches {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
}
.swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  cursor: pointer;
}
.swatch.active {
  border-color: var(--text);
  box-shadow: 0 0 0 2px var(--panel);
}
.file-row {
  display: flex;
  gap: 6px;
}
.password {
  position: relative;
}
.password .input {
  padding-right: 34px;
}
.reveal {
  position: absolute;
  top: 3px;
  right: 3px;
}
.test-result {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius);
  font-size: var(--text-sm);
  word-break: break-word;
  user-select: text;
}
.test-result svg {
  margin-top: 1px;
}
.test-result.ok {
  background: rgba(52, 211, 153, 0.1);
  color: #a7f3d0;
}
.test-result.fail {
  background: var(--danger-soft);
  color: #fecaca;
}
.field-hint {
  margin: -6px 0 0;
}
</style>
