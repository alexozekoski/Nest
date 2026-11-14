import { computed, reactive, ref } from 'vue';
import { api } from '@/api';
import type { AppEvent, SshSessionInfo, TerminalSize } from '@/shared/types';
import { createId } from '@/utils/id';

export type SshTabStatus = 'connecting' | 'connected' | 'closed' | 'error';

/** One terminal tab. A tab keeps its id across reconnects; each connection gets a new session id. */
export interface SshTab {
  id: string;
  serverId: string;
  /** Id of the current (or last) SSH session of this tab. */
  sessionId: string;
  status: SshTabStatus;
  error?: string;
  info?: SshSessionInfo;
}

/** Receives the output of a session. */
export interface SessionListener {
  data(text: string): void;
  closed(reason?: string): void;
}

const tabs = ref<SshTab[]>([]);
const activeId = ref<string | null>(null);
const listeners = new Map<string, SessionListener>();

function tabBySession(sessionId: string): SshTab | undefined {
  return tabs.value.find((t) => t.sessionId === sessionId);
}

/** Opens a new terminal tab for a server. The tab's terminal starts the connection. */
function openTab(serverId: string): SshTab {
  const tab = reactive<SshTab>({ id: createId(), serverId, sessionId: '', status: 'connecting' });
  tabs.value.push(tab);
  activeId.value = tab.id;
  return tab;
}

/** Connects (or reconnects) a tab. Output is delivered to `listener`. */
async function connect(tab: SshTab, size: TerminalSize, listener: SessionListener): Promise<void> {
  if (tab.sessionId) listeners.delete(tab.sessionId);
  const sessionId = createId();
  tab.sessionId = sessionId;
  tab.status = 'connecting';
  tab.error = undefined;
  listeners.set(sessionId, listener);
  try {
    const info = await api.ssh.connect(tab.serverId, sessionId, size);
    if (tab.sessionId !== sessionId) return;
    // The session may already have ended (e.g. the shell exited at once).
    if (tab.status === 'connecting') tab.status = 'connected';
    tab.info = info;
  } catch (error) {
    if (tab.sessionId !== sessionId) return;
    listeners.delete(sessionId);
    tab.status = 'error';
    tab.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

function write(tab: SshTab, data: string): void {
  if (tab.status === 'connected') void api.ssh.write(tab.sessionId, data).catch(() => undefined);
}

function resize(tab: SshTab, size: TerminalSize): void {
  if (tab.status === 'connected') void api.ssh.resize(tab.sessionId, size).catch(() => undefined);
}

async function disconnect(tab: SshTab): Promise<void> {
  if (tab.status === 'connected' || tab.status === 'connecting') await api.ssh.disconnect(tab.sessionId);
}

async function closeTab(id: string): Promise<void> {
  const index = tabs.value.findIndex((t) => t.id === id);
  if (index < 0) return;
  const [tab] = tabs.value.splice(index, 1);
  if (activeId.value === id) activeId.value = tabs.value[Math.min(index, tabs.value.length - 1)]?.id ?? null;
  listeners.delete(tab.sessionId);
  await disconnect(tab).catch(() => undefined);
}

/** Routes `ssh-data` / `ssh-closed` events from the main process to the terminals. */
function handleEvent(event: AppEvent): void {
  if (event.type === 'ssh-data') {
    listeners.get(event.sessionId)?.data(event.data);
  } else if (event.type === 'ssh-closed') {
    const tab = tabBySession(event.sessionId);
    if (tab) {
      tab.status = event.reason ? 'error' : 'closed';
      tab.error = event.reason;
    }
    listeners.get(event.sessionId)?.closed(event.reason);
    listeners.delete(event.sessionId);
  }
}

const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);

/** SSH terminal tabs and the routing of their output. */
export function useSshSessions() {
  return { tabs, activeId, activeTab, openTab, connect, write, resize, disconnect, closeTab, handleEvent };
}
