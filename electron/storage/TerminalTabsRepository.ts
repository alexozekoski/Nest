import type { SavedTerminalTab, SavedTerminalTabs } from '../../src/shared/types';
import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

interface TerminalTabsFile extends SavedTerminalTabs {
  version: 1;
}

/** Tabs kept at most. */
export const MAX_SAVED_TABS = 30;
/** Screen text kept per tab (characters, the end is kept). */
export const MAX_SAVED_SCREEN = 200_000;
/** Changes are written to disk this long after the last one. */
export const TABS_SAVE_DELAY_MS = 1500;

const EMPTY: SavedTerminalTabs = { tabs: [], activeId: null };

/**
 * The terminal tabs that were open (SSH sessions and consoles of this computer) and what their
 * screens showed, in `<userData>/terminal-tabs.json`, so they come back when Nest starts again.
 *
 * Terminal output can show secrets, so the file is encrypted like the other data files. It is
 * kept in memory and written shortly after it changes, and on quit ({@link flush}).
 */
export class TerminalTabsRepository {
  private readonly store: JsonFileStore<TerminalTabsFile>;
  private cache: SavedTerminalTabs | null = null;
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    filePath: string,
    cipher?: StoreCipher,
    private readonly saveDelayMs = TABS_SAVE_DELAY_MS,
  ) {
    this.store = new JsonFileStore<TerminalTabsFile>(filePath, () => ({ version: 1, ...EMPTY }), cipher);
  }

  load(): SavedTerminalTabs {
    if (!this.cache) {
      try {
        this.cache = normalize(this.store.read());
      } catch (error) {
        console.warn('[terminal] Could not read the saved terminal tabs:', error);
        this.cache = { ...EMPTY };
      }
    }
    return { tabs: this.cache.tabs.map((t) => ({ ...t })), activeId: this.cache.activeId };
  }

  save(state: unknown): void {
    this.cache = normalize(state);
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), this.saveDelayMs);
  }

  /** Writes pending changes now (on quit). */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.dirty || !this.cache) return;
    this.dirty = false;
    this.store.write({ version: 1, ...this.cache });
  }
}

function normalize(value: unknown): SavedTerminalTabs {
  if (!value || typeof value !== 'object') return { ...EMPTY };
  const input = value as { tabs?: unknown; activeId?: unknown };
  const tabs: SavedTerminalTab[] = [];
  for (const item of Array.isArray(input.tabs) ? input.tabs : []) {
    if (!item || typeof item !== 'object') continue;
    const { id, serverId, screen } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 100 || typeof serverId !== 'string' || !serverId || serverId.length > 200) continue;
    const text = typeof screen === 'string' ? screen : '';
    tabs.push({ id, serverId, screen: text.length > MAX_SAVED_SCREEN ? text.slice(-MAX_SAVED_SCREEN) : text });
    if (tabs.length >= MAX_SAVED_TABS) break;
  }
  const activeId = typeof input.activeId === 'string' && tabs.some((t) => t.id === input.activeId) ? input.activeId : (tabs[0]?.id ?? null);
  return { tabs, activeId };
}
