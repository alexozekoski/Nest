import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

interface SshHistoryFile {
  version: 1;
  /** Commands per server id, oldest first. */
  history: Record<string, string[]>;
}

/** Commands kept per server (like bash's HISTSIZE). */
export const MAX_HISTORY = 500;
/** Longer "commands" are ignored (most likely pasted text). */
const MAX_COMMAND_LENGTH = 4000;
/** Changes are written to disk this long after the last one. */
export const HISTORY_SAVE_DELAY_MS = 1500;

/**
 * Remembers the commands typed in SSH terminals, per server, in `<userData>/ssh-history.json`.
 *
 * Commands can contain secrets (e.g. `mysql -pSecret`), so the file is encrypted with the
 * operating system keychain like the other data files. Behaves like bash with
 * `HISTCONTROL=ignoreboth:erasedups`: commands starting with a space are not saved and a
 * repeated command moves to the end instead of being stored twice.
 *
 * The history lives in memory and is written to disk shortly after it changes (and on quit,
 * see {@link flush}). Encrypting and writing the file synchronously on every Enter would block
 * the main process exactly when the user presses ↑ to recall the command, delaying the keystroke.
 */
export class SshHistoryRepository {
  private readonly store: JsonFileStore<SshHistoryFile>;
  private cache: Record<string, string[]> | null = null;
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    filePath: string,
    cipher?: StoreCipher,
    private readonly saveDelayMs = HISTORY_SAVE_DELAY_MS,
  ) {
    this.store = new JsonFileStore<SshHistoryFile>(filePath, () => ({ version: 1, history: {} }), cipher);
  }

  /** Commands of a server, oldest first. */
  list(serverId: string): string[] {
    return [...(this.data()[serverId] ?? [])];
  }

  /** Adds a command and returns the updated list. */
  add(serverId: string, command: string): string[] {
    const history = this.data();
    const current = history[serverId] ?? [];
    if (/^\s/.test(command)) return [...current];
    const text = command.trim();
    if (!text || text.length > MAX_COMMAND_LENGTH || /[\r\n]/.test(text)) return [...current];
    const next = [...current.filter((c) => c !== text), text].slice(-MAX_HISTORY);
    history[serverId] = next;
    this.scheduleSave();
    return [...next];
  }

  /** Removes one command (when given) or the whole history of a server. */
  clear(serverId: string, command?: string): string[] {
    const history = this.data();
    if (command === undefined) delete history[serverId];
    else history[serverId] = (history[serverId] ?? []).filter((c) => c !== command);
    this.scheduleSave();
    return [...(history[serverId] ?? [])];
  }

  /** Writes pending changes now. Called when the app quits. */
  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty || !this.cache) return;
    this.dirty = false;
    this.store.write({ version: 1, history: this.cache });
  }

  encryptAtRest(): boolean {
    return this.store.encryptIfPlain();
  }

  private data(): Record<string, string[]> {
    if (!this.cache) this.cache = { ...(this.store.read().history ?? {}) };
    return this.cache;
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.flush();
      } catch (error) {
        console.error('[storage] Could not save the SSH command history:', error);
      }
    }, this.saveDelayMs);
    this.saveTimer.unref?.();
  }
}
