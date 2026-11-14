import { reactive } from 'vue';
import { api } from '@/api';

/** Remembered commands per server id, oldest first (saved encrypted by the main process). */
const history = reactive<Record<string, string[]>>({});
const loading = new Map<string, Promise<void>>();

function ensureLoaded(serverId: string): Promise<void> {
  if (history[serverId]) return Promise.resolve();
  let running = loading.get(serverId);
  if (!running) {
    running = api.ssh
      .history(serverId)
      .then((commands) => {
        history[serverId] = commands;
      })
      .finally(() => loading.delete(serverId));
    loading.set(serverId, running);
  }
  return running;
}

async function add(serverId: string, command: string): Promise<void> {
  history[serverId] = await api.ssh.addHistory(serverId, command);
}

/** Removes one command, or the whole history of the server when `command` is omitted. */
async function clear(serverId: string, command?: string): Promise<void> {
  history[serverId] = await api.ssh.clearHistory(serverId, command);
}

/** Commands typed in SSH terminals, per server, like a shell's history. */
export function useSshHistory() {
  return { history, ensureLoaded, add, clear };
}
