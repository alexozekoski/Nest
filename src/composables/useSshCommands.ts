import { reactive } from 'vue';
import { api } from '@/api';
import type { SshSavedCommand } from '@/shared/types';

/** Saved commands per server id (saved encrypted by the main process). */
const commands = reactive<Record<string, SshSavedCommand[]>>({});
const loading = new Map<string, Promise<void>>();

function ensureLoaded(serverId: string): Promise<void> {
  if (commands[serverId]) return Promise.resolve();
  let running = loading.get(serverId);
  if (!running) {
    running = api.ssh
      .commands(serverId)
      .then((list) => {
        commands[serverId] = list;
      })
      .finally(() => loading.delete(serverId));
    loading.set(serverId, running);
  }
  return running;
}

/** Adds a command, or updates the one with the same id. */
async function save(serverId: string, command: { id?: string; name: string; command: string }): Promise<void> {
  commands[serverId] = await api.ssh.saveCommand(serverId, command);
}

async function remove(serverId: string, id: string): Promise<void> {
  commands[serverId] = await api.ssh.deleteCommand(serverId, id);
}

/** Reads again the lists that changed elsewhere (import of a .nest file). */
function forget(serverIds: string[]): void {
  for (const id of serverIds) {
    if (!commands[id]) continue;
    delete commands[id];
    void ensureLoaded(id).catch(() => undefined);
  }
}

/** Commands saved per SSH server, run from the terminal's side panel. */
export function useSshCommands() {
  return { commands, ensureLoaded, save, remove, forget };
}
