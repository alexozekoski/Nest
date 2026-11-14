<template>
  <BaseModal :title="isEdit ? 'Edit SSH server' : 'New SSH server'" :width="580" @close="emit('close')">
    <form class="form" @submit.prevent="save">
      <div class="row">
        <div class="field grow">
          <label for="ssh-name">Name</label>
          <input id="ssh-name" v-model="form.name" class="input" :placeholder="suggestedName" />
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
        <span class="field-label">Icon <span class="faint">(optional, shown in the server list)</span></span>
        <ThumbnailPicker v-model="form.logo">
          <ServerIcon :color="form.color" :size="20" />
        </ThumbnailPicker>
      </div>

      <div class="row">
        <div class="field grow">
          <label for="ssh-host">Host</label>
          <input id="ssh-host" v-model="form.host" class="input" placeholder="server.example.com or 192.168.0.10" spellcheck="false" />
        </div>
        <div class="field port">
          <label for="ssh-port">Port</label>
          <input id="ssh-port" v-model.number="form.port" class="input" type="number" min="1" max="65535" />
        </div>
      </div>

      <div class="field">
        <label for="ssh-user">User</label>
        <input id="ssh-user" v-model="form.username" class="input" placeholder="ubuntu" autocomplete="off" spellcheck="false" />
      </div>

      <div class="field">
        <span class="field-label">Authentication</span>
        <div class="segmented" role="radiogroup" aria-label="Authentication">
          <button type="button" role="radio" :aria-checked="form.auth === 'password'" :class="{ active: form.auth === 'password' }" @click="form.auth = 'password'">
            <AppIcon name="lock" :size="13" />Password
          </button>
          <button type="button" role="radio" :aria-checked="form.auth === 'key'" :class="{ active: form.auth === 'key' }" @click="form.auth = 'key'">
            <AppIcon name="key" :size="13" />Private key
          </button>
        </div>
      </div>

      <div v-if="form.auth === 'password'" class="field">
        <label for="ssh-password">Password</label>
        <div class="password">
          <input
            id="ssh-password"
            v-model="form.password"
            class="input"
            :type="showSecret ? 'text' : 'password'"
            autocomplete="new-password"
          />
          <button type="button" class="btn btn-ghost btn-icon btn-sm reveal" :title="showSecret ? 'Hide' : 'Show'" @click="showSecret = !showSecret">
            <AppIcon :name="showSecret ? 'lock' : 'view'" :size="14" />
          </button>
        </div>
      </div>

      <template v-else>
        <div class="field">
          <div class="key-header">
            <span class="field-label">Private key</span>
            <div class="segmented small" role="radiogroup" aria-label="Key source">
              <button type="button" role="radio" :aria-checked="keySource === 'text'" :class="{ active: keySource === 'text' }" @click="keySource = 'text'">
                Paste text
              </button>
              <button type="button" role="radio" :aria-checked="keySource === 'file'" :class="{ active: keySource === 'file' }" @click="keySource = 'file'">
                From file
              </button>
            </div>
          </div>

          <textarea
            v-if="keySource === 'text'"
            v-model="keyText"
            class="input mono key-text"
            rows="6"
            spellcheck="false"
            autocomplete="off"
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;…&#10;-----END OPENSSH PRIVATE KEY-----"
          />
          <div v-else class="key-file">
            <button type="button" class="btn" @click="pickKeyFile"><AppIcon name="folder" />Choose key file…</button>
            <span v-if="form.privateKeyFile" class="file-name mono" :title="form.privateKeyFile">{{ form.privateKeyFile }}</span>
            <span v-else-if="form.privateKey" class="faint">Key pasted as text</span>
            <span v-else class="faint">e.g. ~/.ssh/id_ed25519 (not the .pub file)</span>
          </div>
        </div>

        <div class="field">
          <label for="ssh-passphrase">Passphrase <span class="faint">(only for encrypted keys)</span></label>
          <div class="password">
            <input
              id="ssh-passphrase"
              v-model="form.passphrase"
              class="input"
              :type="showSecret ? 'text' : 'password'"
              autocomplete="new-password"
            />
            <button type="button" class="btn btn-ghost btn-icon btn-sm reveal" :title="showSecret ? 'Hide' : 'Show'" @click="showSecret = !showSecret">
              <AppIcon :name="showSecret ? 'lock' : 'view'" :size="14" />
            </button>
          </div>
        </div>

        <div v-if="keyStatus" class="key-status" :class="keyStatus.ok ? 'ok' : 'fail'">
          <AppIcon :name="keyStatus.ok ? 'check' : 'alert'" :size="13" />
          <span>{{ keyStatus.message }}</span>
        </div>
      </template>

      <p class="field-hint">
        <AppIcon name="lock" :size="12" />
        Servers are saved encrypted with your operating system keychain, including passwords, private keys and passphrases.
      </p>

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
 * Create / edit an SSH server: host, user and either a password or a private key, pasted
 * as text or loaded from a file (the key text is then stored, encrypted, with the server).
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { api } from '@/api';
import { useSshServers } from '@/composables/useSshServers';
import { useToasts } from '@/composables/useToasts';
import type { SshServerConfig } from '@/shared/types';
import AppIcon from '../common/AppIcon.vue';
import BaseModal from '../common/BaseModal.vue';
import ThumbnailPicker from '../common/ThumbnailPicker.vue';
import { CONNECTION_COLORS } from '../database/engines';
import ServerIcon from './ServerIcon.vue';

const props = defineProps<{ server?: SshServerConfig | null }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', server: SshServerConfig, isNew: boolean): void;
}>();

const { save: saveServer } = useSshServers();
const toasts = useToasts();
const isEdit = computed(() => Boolean(props.server?.id));

const form = reactive<SshServerConfig>(
  props.server
    ? { ...props.server }
    : {
        id: '',
        name: '',
        host: '',
        port: 22,
        username: '',
        auth: 'password',
        password: '',
        privateKey: '',
        passphrase: '',
        color: CONNECTION_COLORS[2],
        createdAt: '',
        updatedAt: '',
      },
);

const keySource = ref<'text' | 'file'>(form.privateKeyFile ? 'file' : 'text');
const showSecret = ref(false);
const testing = ref(false);
const saving = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);
const keyStatus = ref<{ ok: boolean; message: string } | null>(null);

const suggestedName = computed(() => {
  const host = form.host?.trim();
  if (!host) return 'My server';
  return `${form.username?.trim() ? `${form.username.trim()}@` : ''}${host}`;
});

/** Editing the pasted text detaches the key from the file it was loaded from. */
const keyText = computed({
  get: () => form.privateKey ?? '',
  set: (value: string) => {
    form.privateKey = value;
    form.privateKeyFile = undefined;
  },
});

async function pickKeyFile(): Promise<void> {
  try {
    const file = await api.ssh.pickKeyFile();
    if (!file) return;
    form.privateKey = file.content;
    form.privateKeyFile = file.path;
  } catch (error) {
    keyStatus.value = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/* Validate the key (and passphrase) shortly after they change. */
let keyTimer: number | undefined;
watch(
  () => [form.auth, form.privateKey, form.passphrase] as const,
  () => {
    window.clearTimeout(keyTimer);
    if (form.auth !== 'key' || !form.privateKey?.trim()) {
      keyStatus.value = null;
      return;
    }
    keyTimer = window.setTimeout(checkKey, 350);
  },
  { immediate: true },
);
onBeforeUnmount(() => window.clearTimeout(keyTimer));

async function checkKey(): Promise<void> {
  try {
    const info = await api.ssh.checkKey(form.privateKey ?? '', form.passphrase || undefined);
    keyStatus.value = { ok: true, message: `Valid ${info.type} key${info.comment ? ` (${info.comment})` : ''}.` };
  } catch (error) {
    keyStatus.value = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function toConfig(): SshServerConfig {
  return {
    ...form,
    name: form.name.trim() || suggestedName.value,
    host: form.host.trim(),
    username: form.username.trim(),
    port: Number(form.port) || 22,
  };
}

function validate(): string | null {
  if (!form.host?.trim()) return 'Enter the server host.';
  if (/\s/.test(form.host.trim())) return 'The host cannot contain spaces.';
  if (!form.username?.trim()) return 'Enter the user name.';
  if (form.port && (form.port < 1 || form.port > 65535)) return 'Port must be 1–65535.';
  if (form.auth === 'key' && !form.privateKey?.trim()) return 'Paste the private key or load it from a file.';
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
    testResult.value = { ok: true, message: await api.ssh.test(toConfig()) };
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
    const saved = await saveServer(toConfig());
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
.segmented {
  display: inline-flex;
  align-self: flex-start;
  padding: 2px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-sunken);
}
.segmented button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.segmented button.active {
  background: var(--accent-soft);
  color: var(--text);
}
.segmented.small button {
  height: 22px;
  padding: 0 9px;
  font-size: var(--text-xs);
}
.key-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.key-text {
  height: auto;
  min-height: 110px;
  padding: 8px 10px;
  font-size: var(--text-xs);
  line-height: 1.45;
  resize: vertical;
}
.key-file {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.file-name {
  overflow: hidden;
  color: var(--text-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}
.key-status {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: -6px;
  font-size: var(--text-sm);
}
.key-status svg {
  margin-top: 2px;
}
.key-status.ok {
  color: var(--success);
}
.key-status.fail {
  color: var(--danger);
}
.password {
  position: relative;
}
.password .input {
  width: 100%;
  padding-right: 34px;
}
.reveal {
  position: absolute;
  top: 3px;
  right: 3px;
}
.field-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -4px 0 0;
}
.test-result {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius);
  font-size: var(--text-sm);
  white-space: pre-wrap;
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
</style>
