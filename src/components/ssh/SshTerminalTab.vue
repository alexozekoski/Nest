<template>
  <div class="ssh-tab">
    <div class="toolbar">
      <span class="status-dot" :class="tab.status" :title="statusLabel" />
      <ServerIcon :logo="server?.logo" :color="server?.color" :size="16" />
      <span class="name">{{ server?.name ?? 'Deleted server' }}</span>
      <span class="address mono">{{ address }}</span>
      <span v-if="tab.info?.keyType" class="host-key mono" :title="`Host key ${tab.info.keyType} ${tab.info.fingerprint}`">
        <AppIcon name="key" :size="12" />{{ tab.info.keyType }}
      </span>
      <span class="spacer" />
      <span class="hint">Ctrl+Shift+C / Ctrl+V · right-click: copy or paste</span>
      <button
        v-if="tab.status === 'closed' || tab.status === 'error'"
        class="btn btn-sm"
        :disabled="!server"
        title="Connect again (or press Enter in the terminal)"
        @click="reconnect"
      >
        <AppIcon name="refresh" :size="13" />Reconnect
      </button>
      <button v-else class="btn btn-ghost btn-sm" :title="local ? 'End the console' : 'Close the SSH session'" @click="disconnect">
        <AppIcon name="power" :size="13" />Disconnect
      </button>
      <button
        class="btn btn-ghost btn-icon btn-sm"
        :class="{ toggled: showHistory }"
        title="Saved commands and history"
        @click="showHistory = !showHistory"
      >
        <AppIcon name="history" :size="14" />
      </button>
    </div>

    <div class="body">
      <div class="terminal-frame" @contextmenu.prevent="onContextMenu">
        <div ref="host" class="terminal-host" />
      </div>
      <SshHistoryPanel v-if="showHistory" :server-id="tab.serverId" @insert="insert" @run="run" @hide="showHistory = false" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * One terminal tab: an xterm.js terminal connected to an interactive shell on an SSH server, or
 * to a console of this computer (`local:` ids: Command Prompt, PowerShell, the user's shell).
 *
 * The shell runs with a real pseudo-terminal, so it behaves like a local Ubuntu terminal:
 * ↑ / ↓ and Ctrl+R browse the shell history, Tab completes, and full-screen programs (vim,
 * htop, less...) work. Commands run at a shell prompt are also remembered by Nest, per server,
 * in the history panel.
 */
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { IDisposable } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { registerTerminal } from '@/bridge/registry';
import type { TerminalRead, TerminalRun } from '@/bridge/registry';
import { usePersistentRef } from '@/composables/usePersistentRef';
import { joinTerminalRows, splitRunLines, terminalText } from '@/shared/bridge';
import { serverAddress, useSshServers } from '@/composables/useSshServers';
import { isLocalId } from '@/shared/localTerminal';
import { useSshHistory } from '@/composables/useSshHistory';
import { useSshSessions } from '@/composables/useSshSessions';
import type { SshTab } from '@/composables/useSshSessions';
import { useToasts } from '@/composables/useToasts';
import AppIcon from '../common/AppIcon.vue';
import ServerIcon from './ServerIcon.vue';
import SshHistoryPanel from './SshHistoryPanel.vue';
import { commandFromLine, TERMINAL_THEME } from './terminal';

const props = defineProps<{ tab: SshTab; active: boolean }>();

const sessions = useSshSessions();
const { getServer } = useSshServers();
const history = useSshHistory();
const toasts = useToasts();
const showHistory = usePersistentRef('ssh-history-panel', true);

const host = ref<HTMLElement | null>(null);
const server = computed(() => getServer(props.tab.serverId));
/** A console of this computer rather than an SSH session. */
const local = computed(() => isLocalId(props.tab.serverId));
/**
 * Clears what is typed at the prompt before the bridge runs a command: Ctrl+U for Unix shells,
 * Escape for Command Prompt and PowerShell.
 */
const clearLine = computed(() => (local.value && /^local:(cmd|powershell)/.test(props.tab.serverId) ? '\x1b' : '\x15'));
const address = computed(() => (server.value ? serverAddress(server.value) : ''));
const statusLabel = computed(
  () => ({ connecting: 'Connecting…', connected: 'Connected', closed: 'Disconnected', error: 'Connection failed' })[props.tab.status],
);

/** Lines kept above the screen. */
const SCROLLBACK = 10000;

let term: Terminal | null = null;
let fit: FitAddon | null = null;
let observer: ResizeObserver | null = null;
let fitFrame = 0;
const disposables: IDisposable[] = [];

const GRAY = '\x1b[90m';
const RED = '\x1b[31m';
const RESET = '\x1b[0m';
const toTerminal = (text: string) => text.replace(/\r?\n/g, '\r\n');

/* ---------------------------------------------------------------- Connection */

function size() {
  return { cols: term?.cols ?? 80, rows: term?.rows ?? 24 };
}

async function start(): Promise<void> {
  if (!term) return;
  resetCapture();
  if (!server.value) {
    term.write(`${RED}This server was deleted.${RESET}\r\n`);
    return;
  }
  term.write(local.value ? `${GRAY}Starting ${server.value.name}…${RESET}\r\n` : `${GRAY}Connecting to ${address.value}…${RESET}\r\n`);
  try {
    await sessions.connect(props.tab, size(), {
      data: (text) => {
        term?.write(text);
        for (const observer of outputObservers) observer(text);
      },
      closed: (reason) => {
        if (reason) term?.write(`\r\n${RED}${toTerminal(reason)}${RESET}\r\n`);
        term?.write(`\r\n${GRAY}Connection closed. Press Enter to reconnect.${RESET}\r\n`);
      },
    });
    if (props.tab.info?.newHostKey) {
      toasts.info(`First connection to ${server.value?.host}: its host key (${props.tab.info.keyType} ${props.tab.info.fingerprint}) was saved.`);
    }
    sessions.resize(props.tab, size()); // the panel may have been resized while connecting
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    term.write(`${RED}${toTerminal(message)}${RESET}\r\n${GRAY}Press Enter to try again.${RESET}\r\n`);
  }
}

function reconnect(): void {
  term?.write('\r\n');
  void start();
  term?.focus();
}

function disconnect(): void {
  void sessions.disconnect(props.tab).catch((error) => toasts.error(error));
}

/** Sends input to the shell (and tracks it for the command history). */
function send(data: string): void {
  if (props.tab.status === 'connected') {
    trackInput(data);
    sessions.write(props.tab, data);
  } else if ((props.tab.status === 'closed' || props.tab.status === 'error') && data === '\r' && server.value) {
    reconnect();
  }
}

/* ---------------------------------------------------- Command history capture */
/*
 * The command is read from the screen, not from the keys pressed: when Enter is pressed at a
 * shell prompt, the text after the prompt on that line is the command, whatever editing,
 * Tab completion or ↑ recall produced it. Text the server does not echo (passwords) is
 * therefore never recorded, and full-screen programs (alternate screen) are ignored.
 */
let promptText: string | null = null;
let awaitingLine = false;

function resetCapture(): void {
  promptText = null;
  awaitingLine = false;
}

/** Text of a logical line (wrapped rows joined) ending at `endRow`, up to `endColumn` on that row. */
function logicalLine(endRow: number, endColumn?: number): string {
  if (!term) return '';
  const buffer = term.buffer.active;
  let start = endRow;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
  let text = '';
  for (let row = start; row < endRow; row++) text += buffer.getLine(row)?.translateToString(false) ?? '';
  return text + (buffer.getLine(endRow)?.translateToString(false, 0, endColumn) ?? '');
}

function trackInput(data: string): void {
  if (!term || term.buffer.active.type !== 'normal' || data === '\x03' || data === '\x04') {
    resetCapture(); // full-screen program, Ctrl+C or Ctrl+D
    return;
  }
  if (promptText === null) {
    const buffer = term.buffer.active;
    promptText = logicalLine(buffer.baseY + buffer.cursorY, buffer.cursorX);
  }
  if (data.includes('\r')) awaitingLine = true;
}

/** Called for every line feed written to the terminal: the first one after Enter ends the command line. */
function onLineFeed(): void {
  if (!awaitingLine || !term) return;
  const prompt = promptText;
  resetCapture();
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal' || !prompt) return;
  const command = commandFromLine(prompt, logicalLine(buffer.baseY + buffer.cursorY - 1));
  if (command) void history.add(props.tab.serverId, command).catch(() => undefined);
}

/** Replaces what is typed at the prompt with `command` (Ctrl+E, Ctrl+U, then the text). */
function insert(command: string, run = false): void {
  if (props.tab.status !== 'connected') {
    toasts.info('Connect first: the terminal is not connected.');
    return;
  }
  if (term?.buffer.active.type !== 'normal') {
    toasts.info('Leave the full-screen program first (e.g. quit vim or less).');
    return;
  }
  send(`\x05\x15${command}${run ? '\r' : ''}`);
  term?.focus();
}

function run(command: string): void {
  insert(command, true);
}

/* ------------------------------------------------- Assistant bridge access */
/*
 * The bridge (ssh.tabs.read / write / run) reads this terminal's screen and types into it like
 * the keyboard does, so the user sees everything it does. See src/bridge/handlers.ts.
 */
const outputObservers = new Set<(text: string) => void>();

/** Lines of the rows `from`..`to` (wrapped rows joined). */
function screenLines(from: number, to: number): string[] {
  const buffer = term?.buffer.active;
  if (!buffer) return [];
  let start = Math.max(0, from);
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
  const rows: { text: string; wrapped: boolean }[] = [];
  for (let row = start; row <= to; row++) {
    const line = buffer.getLine(row);
    if (line) rows.push({ text: line.translateToString(false), wrapped: line.isWrapped && row > start });
  }
  return joinTerminalRows(rows);
}

function readForBridge(count: number): TerminalRead {
  const buffer = term?.buffer.active;
  if (!buffer) return { screen: 'normal', lines: [] };
  // The last row with text, or the cursor row when it is lower (a fresh prompt).
  let last = buffer.length - 1;
  const cursorRow = buffer.baseY + buffer.cursorY;
  while (last > cursorRow && !buffer.getLine(last)?.translateToString(true)) last--;
  // Wrapped lines take several rows: read a few more rows than lines asked for.
  const lines = screenLines(last - count * 4, last);
  return { screen: buffer.type === 'alternate' ? 'alternate' : 'normal', lines: lines.slice(-count) };
}

/** Resolves once the terminal has processed everything written to it so far. */
function flushTerminal(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 300);
    term?.write('', () => {
      clearTimeout(timer);
      resolve();
    });
    if (!term) resolve();
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a command at the prompt and returns what it printed once the output settles. */
async function runForBridge(command: string, timeoutMs: number, quietMs: number): Promise<TerminalRun> {
  if (!term) throw new Error('The terminal is closed.');
  const started = Date.now();
  const buffer = () => term!.buffer.active;
  const startRow = buffer().baseY + buffer().cursorY;
  let raw = '';
  let lastOutput = 0;
  const observer = (text: string) => {
    raw += text;
    lastOutput = Date.now();
  };
  outputObservers.add(observer);
  let timedOut = false;
  try {
    // Clear anything already typed at the prompt, then type the command.
    send(`${clearLine.value}${command}\r`);
    for (;;) {
      await sleep(50);
      const now = Date.now();
      if (lastOutput && now - lastOutput >= quietMs) break;
      if (props.tab.status !== 'connected' || !term) break;
      if (now - started >= timeoutMs) {
        timedOut = true;
        break;
      }
    }
    await flushTerminal();
  } finally {
    outputObservers.delete(observer);
  }
  if (!term) throw new Error('The terminal was closed while the command ran.');
  const full = buffer().length >= term.rows + SCROLLBACK;
  // A full scrollback drops old rows, which moves row numbers: read the raw output instead.
  const lines = full ? terminalText(raw).split('\n') : screenLines(startRow, buffer().baseY + buffer().cursorY);
  return { ...splitRunLines(lines), timedOut, durationMs: Date.now() - started };
}

onBeforeUnmount(
  registerTerminal(props.tab.id, {
    read: readForBridge,
    write: (data) => send(data),
    run: runForBridge,
  }),
);

/* ---------------------------------------------------------- Clipboard */

function copySelection(): boolean {
  const text = term?.getSelection();
  if (!text) return false;
  void navigator.clipboard.writeText(text);
  return true;
}

async function pasteFromClipboard(): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (text) term?.paste(text);
  } catch {
    toasts.info('Use Ctrl+Shift+V to paste.');
  }
}

/** Right-click copies the selection, or pastes when nothing is selected (like PuTTY / Windows Terminal). */
function onContextMenu(): void {
  if (copySelection()) term?.clearSelection();
  else void pasteFromClipboard();
  term?.focus();
}

/** Keys handled by the app instead of being sent to the shell. Returning `false` skips xterm. */
function onKey(event: KeyboardEvent): boolean {
  if (event.type !== 'keydown') return true;
  const ctrl = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (ctrl && !event.altKey && ['1', '2', '3'].includes(key)) return false; // workspace shortcuts
  if (ctrl && event.shiftKey && key === 'c') {
    copySelection();
    event.preventDefault();
    return false;
  }
  if (ctrl && !event.shiftKey && key === 'c' && term?.hasSelection()) {
    copySelection();
    term.clearSelection();
    event.preventDefault();
    return false;
  }
  // Ctrl+V / Ctrl+Shift+V / Shift+Insert: let the browser paste into xterm (it then sends the text).
  if ((ctrl && key === 'v') || (event.shiftKey && key === 'insert')) return false;
  return true;
}

/* ---------------------------------------------------------- Lifecycle */

function fitNow(): void {
  if (!term || !fit || !host.value || host.value.clientWidth === 0 || host.value.clientHeight === 0) return;
  try {
    fit.fit();
  } catch {
    /* not measurable yet */
  }
}

function scheduleFit(): void {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(fitNow);
}

onMounted(() => {
  if (!host.value) return;
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
  term = new Terminal({
    cursorBlink: true,
    fontFamily,
    fontSize: 13,
    lineHeight: 1.15,
    scrollback: SCROLLBACK,
    macOptionIsMeta: true,
    theme: TERMINAL_THEME,
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host.value);
  term.attachCustomKeyEventHandler(onKey);
  disposables.push(
    term.onData(send),
    term.onLineFeed(onLineFeed),
    term.onResize(({ cols, rows }) => sessions.resize(props.tab, { cols, rows })),
  );
  fitNow();
  observer = new ResizeObserver(scheduleFit);
  observer.observe(host.value);
  if (props.active) term.focus();
  if (props.tab.restoredScreen) {
    // What this tab showed when Nest was last closed.
    term.write(`${toTerminal(props.tab.restoredScreen)}\r\n${GRAY}── Restored from the previous session ──${RESET}\r\n`);
  }
  if (props.tab.autoStart === false) {
    term.write(`${GRAY}Press Enter to ${local.value ? 'start the console' : 'connect'}.${RESET}\r\n`);
    return;
  }
  void start();
});

watch(
  () => props.active,
  async (active) => {
    if (!active) return;
    await nextTick();
    fitNow();
    term?.focus();
  },
);

watch(showHistory, () => void nextTick(scheduleFit));

onBeforeUnmount(() => {
  cancelAnimationFrame(fitFrame);
  observer?.disconnect();
  for (const disposable of disposables) disposable.dispose();
  term?.dispose();
  term = null;
});

defineExpose({ focus: () => term?.focus() });
</script>

<style scoped>
.ssh-tab {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  white-space: nowrap;
}
.name {
  font-weight: 600;
}
.address {
  color: var(--text-muted);
  font-size: var(--text-sm);
}
.host-key {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-faint);
  font-size: var(--text-xs);
}
.spacer {
  flex: 1;
}
.hint {
  overflow: hidden;
  color: var(--text-faint);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
}
.toggled {
  background: var(--accent-soft);
  color: var(--accent);
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-faint);
}
.status-dot.connecting {
  background: var(--warning);
}
.status-dot.connected {
  background: var(--success);
  box-shadow: 0 0 6px rgba(52, 211, 153, 0.6);
}
.status-dot.error {
  background: var(--danger);
}
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.terminal-frame {
  flex: 1;
  min-width: 0;
  padding: 6px 0 0 10px;
  background: #080b0f;
}
.terminal-host {
  width: 100%;
  height: 100%;
}
.terminal-host :deep(.xterm) {
  height: 100%;
}
.terminal-host :deep(.xterm-viewport) {
  background: transparent !important;
}
</style>
