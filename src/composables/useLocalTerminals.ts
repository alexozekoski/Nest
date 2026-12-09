import { ref } from 'vue';
import { api } from '@/api';
import { parseLocalId, profileName } from '@/shared/localTerminal';
import type { LocalProfile } from '@/shared/localTerminal';
import type { SshServerConfig } from '@/shared/types';

/* Local consoles of this computer (Command Prompt, PowerShell, the user's shell). */
const profiles = ref<LocalProfile[]>([]);
let loading: Promise<void> | null = null;

function load(): Promise<void> {
  loading ??= api.ssh
    .localProfiles()
    .then((list) => {
      profiles.value = list;
    })
    .catch((error) => {
      loading = null;
      throw error;
    });
  return loading;
}

function profile(id: string): LocalProfile | undefined {
  const known = profiles.value.find((p) => p.id === id);
  if (known) return known;
  const parsed = parseLocalId(id);
  return parsed ? { id, ...parsed, name: profileName(parsed.shell, parsed.admin), command: '' } : undefined;
}

/**
 * A local console shown like a saved server, so terminal tabs, the history and saved commands
 * treat both alike. It has no address or credentials.
 */
function asServer(id: string): SshServerConfig | undefined {
  const p = profile(id);
  if (!p) return undefined;
  return {
    id,
    name: p.name,
    host: '',
    port: 0,
    username: '',
    auth: 'password',
    color: p.admin ? '#f59e0b' : '#64748b',
    createdAt: '',
    updatedAt: '',
  };
}

export function useLocalTerminals() {
  return { profiles, load, profile, asServer };
}
