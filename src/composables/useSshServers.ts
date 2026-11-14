import { ref } from 'vue';
import { api } from '@/api';
import type { SshServerConfig } from '@/shared/types';

/* Module-level state shared by the SSH workspace components. */
const servers = ref<SshServerConfig[]>([]);
const loaded = ref(false);

async function load(): Promise<void> {
  servers.value = await api.ssh.list();
  loaded.value = true;
}

function getServer(id: string): SshServerConfig | undefined {
  return servers.value.find((s) => s.id === id);
}

async function save(server: SshServerConfig): Promise<SshServerConfig> {
  const saved = await api.ssh.save(server);
  const index = servers.value.findIndex((s) => s.id === saved.id);
  if (index >= 0) servers.value.splice(index, 1, saved);
  else servers.value.push(saved);
  return saved;
}

async function remove(id: string): Promise<void> {
  await api.ssh.remove(id);
  servers.value = servers.value.filter((s) => s.id !== id);
}

/** `user@host` or `user@host:port` when the port is not 22. */
export function serverAddress(server: Pick<SshServerConfig, 'username' | 'host' | 'port'>): string {
  const user = server.username ? `${server.username}@` : '';
  return `${user}${server.host}${server.port && server.port !== 22 ? `:${server.port}` : ''}`;
}

/** Saved SSH servers. */
export function useSshServers() {
  return { servers, loaded, load, getServer, save, remove };
}
