<template>
  <div class="auth-editor">
    <div class="field type">
      <label for="auth-type">Type</label>
      <select id="auth-type" class="select" :value="modelValue.type" @change="setType($event)">
        <option value="none">No auth</option>
        <option value="bearer">Bearer token</option>
        <option value="basic">Basic auth</option>
      </select>
    </div>

    <p v-if="modelValue.type === 'none'" class="faint">No Authorization header is added.</p>

    <div v-else-if="modelValue.type === 'bearer'" class="field">
      <label for="auth-token">Token</label>
      <input
        id="auth-token"
        class="input mono"
        :value="modelValue.token"
        placeholder="eyJhbGciOi…"
        spellcheck="false"
        @input="patch({ token: inputValue($event) })"
      />
      <span class="field-hint">Sent as <code>Authorization: Bearer &lt;token&gt;</code>.</span>
    </div>

    <template v-else>
      <div class="row">
        <div class="field">
          <label for="auth-user">Username</label>
          <input id="auth-user" class="input" :value="modelValue.username" @input="patch({ username: inputValue($event) })" />
        </div>
        <div class="field">
          <label for="auth-pass">Password</label>
          <input
            id="auth-pass"
            class="input"
            type="password"
            :value="modelValue.password"
            @input="patch({ password: inputValue($event) })"
          />
        </div>
      </div>
      <span class="field-hint">Sent as <code>Authorization: Basic base64(username:password)</code>.</span>
    </template>

    <p class="field-hint">An Authorization header set manually in the Headers tab takes precedence.</p>
  </div>
</template>

<script setup lang="ts">
/** Authorization helper: none, bearer token or basic auth. */
import type { AuthType, RequestAuth } from '@/shared/types';
import { inputValue } from '@/utils/dom';

const props = defineProps<{ modelValue: RequestAuth }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: RequestAuth): void }>();

function patch(changes: Partial<RequestAuth>): void {
  emit('update:modelValue', { ...props.modelValue, ...changes });
}

function setType(event: Event): void {
  patch({ type: inputValue(event) as AuthType });
}
</script>

<style scoped>
.auth-editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 620px;
  padding: 14px 16px;
  overflow: auto;
}
.type {
  max-width: 240px;
}
.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
p {
  margin: 0;
}
code {
  font-family: var(--font-mono);
  color: var(--text-muted);
}
</style>
