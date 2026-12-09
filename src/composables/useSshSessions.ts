import { computed, reactive, ref } from 'vue';
import { api } from '@/api';
import type { AppEvent, SshSessionInfo, TerminalSize } from '@/shared/types';
import { terminalOf } from '@/bridge/registry';
import { isLocalId } from '@/shared/localTerminal';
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
  /** Screen text saved by the previous Nest session, shown before the new connection. */
  restoredScreen?: string;
  /** `false` for a restored tab that waits for Enter (administrator consoles). */
  autoStart?: boolean;
}

/** Receives the output of a session. */
export interface SessionListener {
  data(text: string): void;
  closed(reason?: string): void;
}

const tabs = ref<SshTab[]>([]);
/** Selected tab of the SSH workspace. */
const activeId = ref<string | null>(null);
/** Selected tab of the Terminal workspace (consoles of this computer, `local:` ids). */
const activeLocalId = ref<string | null>(null);

/** The selection of the workspace a tab belongs to. */
const activeFor = (serverId: string) => (isLocalId(serverId) ? activeLocalId : activeId);
const listeners = new Map<string, SessionListener>();

function tabBySession(sessionId: string): SshTab | undefined {
  return tabs.value.find((t) => t.sessionId === sessionId);
}

/** Opens a new terminal tab for a server. The tab's terminal starts the connection. */
function openTab(serverId: string): SshTab {
  const tab = reactive<SshTab>({ id: createId(), serverId, sessionId: '', status: 'connecting' });
  tabs.value.push(tab);
  activeFor(serverId).value = tab.id;
  schedulePersist();
  return tab;
}

/* ------------------------------------------------------------ Saved tabs */
/*
 * The open tabs and what their screens show are saved (encrypted, by the main process) a moment
 * after they change, and come back when Nest starts: the screen text first, then a new
 * connection. Administrator consoles wait for Enter, so the Windows prompt never appears unasked.
 */

/** Lines of screen and scrollback saved per tab. */
const SAVED_LINES = 2000;
const PERSIST_DELAY_MS = 2000;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let restored = false;

function snapshot() {
  return {
    tabs: tabs.value.map((tab) => ({
      id: tab.id,
      serverId: tab.serverId,
      screen: terminalOf(tab.id)?.read(SAVED_LINES).lines.join('\n') ?? tab.restoredScreen ?? '',
    })),
    activeId: activeId.value ?? activeLocalId.value,
  };
}

function persistNow(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  if (!restored) return; // never overwrite the saved tabs before they were restored
  void api.ssh.saveTabs(snapshot()).catch(() => undefined);
}

/** Saves the tabs a moment after the last change (new output, opened or closed tab). */
function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(persistNow, PERSIST_DELAY_MS);
}

/**
 * Reopens the tabs of the previous session, once. `exists` tells which saved servers still
 * exist; tabs of deleted servers are dropped.
 */
async function restore(exists: (serverId: string) => boolean): Promise<void> {
  if (restored) return;
  try {
    const saved = await api.ssh.loadTabs();
    for (const item of saved.tabs) {
      if (!exists(item.serverId) || tabs.value.some((t) => t.id === item.id)) continue;
      const admin = isLocalId(item.serverId) && item.serverId.endsWith(':admin');
      tabs.value.push(
        reactive<SshTab>({
          id: item.id,
          serverId: item.serverId,
          sessionId: '',
          status: admin ? 'closed' : 'connecting',
          restoredScreen: item.screen,
          autoStart: !admin,
        }),
      );
    }
    for (const local of [false, true]) {
      const selected = local ? activeLocalId : activeId;
      if (selected.value) continue;
      const own = tabs.value.filter((t) => isLocalId(t.serverId) === local);
      selected.value = own.find((t) => t.id === saved.activeId)?.id ?? own[0]?.id ?? null;
    }
  } finally {
    restored = true;
  }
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
  const selected = activeFor(tab.serverId);
  if (selected.value === id) {
    // Select the neighbour in the same workspace.
    const local = isLocalId(tab.serverId);
    const own = tabs.value.filter((t) => isLocalId(t.serverId) === local);
    const before = tabs.value.slice(0, index).filter((t) => isLocalId(t.serverId) === local).length;
    selected.value = own[Math.min(before, own.length - 1)]?.id ?? null;
  }
  listeners.delete(tab.sessionId);
  schedulePersist();
  await disconnect(tab).catch(() => undefined);
}

/** Routes `ssh-data` / `ssh-closed` events from the main process to the terminals. */
function handleEvent(event: AppEvent): void {
  if (event.type === 'ssh-data') {
    listeners.get(event.sessionId)?.data(event.data);
    schedulePersist();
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
  return { tabs, activeId, activeLocalId, activeTab, openTab, connect, write, resize, disconnect, closeTab, handleEvent, restore, schedulePersist, persistNow };
}
