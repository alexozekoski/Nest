import fs from 'node:fs';
import path from 'node:path';
import type { AppEvent } from '../../src/shared/types';
import { errorMessage } from '../database/DatabaseDriver';
import { describeSummary, redactSecrets } from './ImportService';
import type { ImportService } from './ImportService';

/**
 * Watches an "inbox" folder and imports every `.json` file dropped into it.
 *
 * This lets scripts, the `npm run import` CLI, or an AI assistant add requests and
 * connections to a running Nest just by writing a file. After processing:
 *  - imported files move to `inbox/processed/`;
 *  - rejected files move to `inbox/failed/`, next to a `.error.txt` explaining why.
 * Both copies have passwords, tokens, API keys and other secrets replaced with `***`.
 *
 * Any program can write to the inbox, so connections in inbox files are always added as new
 * ones: a saved connection is never changed from here, even with the same id or name.
 *
 * Files are processed one at a time, in the order they are noticed. Writers should create
 * the file under another extension (e.g. `.tmp`) and rename it to `.json` when complete;
 * as a safety net the watcher also waits until the file size stops changing.
 */
export class InboxWatcher {
  private watcher: fs.FSWatcher | null = null;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    readonly dir: string,
    private readonly importer: ImportService,
    private readonly notify: (event: AppEvent) => void,
  ) {}

  start(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    // Files dropped while the app was closed.
    for (const name of fs.readdirSync(this.dir)) this.schedule(name);

    try {
      this.watcher = fs.watch(this.dir, (_event, name) => {
        if (name) this.schedule(name.toString());
      });
      this.watcher.on('error', (error) => console.warn('[inbox] Watcher error:', error));
      console.log(`[inbox] Watching ${this.dir} for .json files to import.`);
    } catch (error) {
      console.warn(`[inbox] Cannot watch ${this.dir}:`, error);
    }
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private schedule(name: string): void {
    if (!name.toLowerCase().endsWith('.json')) return;
    const pending = this.timers.get(name);
    if (pending) clearTimeout(pending);
    // Debounce: editors and copy operations emit several events per file.
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        this.queue = this.queue
          .then(() => this.process(path.join(this.dir, name)))
          .catch((error) => console.error('[inbox] Unexpected error:', error));
      }, 400),
    );
  }

  private async process(file: string): Promise<void> {
    if (!(await waitUntilStable(file))) return; // already moved or deleted
    const name = path.basename(file);
    const source = `inbox/${name}`;

    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      console.error(`[inbox] Cannot read ${name}:`, error);
      return;
    }

    try {
      const summary = this.importer.importText(text, source, undefined, { addConnectionsOnly: true });
      this.archive(file, 'processed', redactSecrets(text));
      console.log(`[inbox] Imported ${name}: ${describeSummary(summary)}.`);
      for (const warning of summary.warnings) console.warn(`[inbox] ${name}: ${warning}`);
      this.notify({ type: 'import-applied', summary });
    } catch (error) {
      const message = errorMessage(error);
      // Secrets are removed from the archived copy too; invalid JSON is kept as is.
      const target = this.archive(file, 'failed', redactSecrets(text));
      if (target) fs.writeFileSync(`${target}.error.txt`, `${message}\n`, 'utf8');
      console.error(`[inbox] Rejected ${name}:\n${message}`);
      this.notify({ type: 'import-failed', source, error: message });
    }
  }

  /**
   * Moves a file into a sub-folder, prefixed with a timestamp so names never collide.
   * When `content` is given it is written instead of the original bytes.
   */
  private archive(file: string, folder: 'processed' | 'failed', content?: string): string | null {
    try {
      const dir = path.join(this.dir, folder);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const target = path.join(dir, `${stamp}_${path.basename(file)}`);
      if (content === undefined) {
        fs.renameSync(file, target);
      } else {
        fs.writeFileSync(target, content, 'utf8');
        fs.unlinkSync(file);
      }
      return target;
    } catch (error) {
      console.warn(`[inbox] Could not move ${file} to ${folder}/:`, error);
      return null;
    }
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves `true` once the file size is stable, or `false` if the file disappeared. */
async function waitUntilStable(file: string): Promise<boolean> {
  let previous = -1;
  for (let attempt = 0; attempt < 20; attempt++) {
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return false;
    }
    if (size > 0 && size === previous) return true;
    previous = size;
    await delay(150);
  }
  return true;
}
