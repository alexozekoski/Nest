import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicWrite';
import type { StoreCipher } from './StoreCipher';

/** Marker of an encrypted file: `{ "format": "nest-encrypted", "version": 1, "data": "<base64>" }`. */
const ENCRYPTED_FORMAT = 'nest-encrypted';
/** Markers written under the app's previous names, still read. */
const LEGACY_ENCRYPTED_FORMATS = ['drove-encrypted'];

interface EncryptedEnvelope {
  format: string;
  version: 1;
  data: string;
}

function isEnvelope(value: unknown): value is EncryptedEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const { format, data } = value as EncryptedEnvelope;
  return (format === ENCRYPTED_FORMAT || LEGACY_ENCRYPTED_FORMATS.includes(format)) && typeof data === 'string';
}

/**
 * JSON file persistence with optional encryption at rest and atomic writes.
 *
 * - With a cipher whose keychain is available, the whole document is encrypted, so nothing
 *   (hosts, user names, passwords, tokens, headers...) is readable on disk.
 * - Plain files written by older versions are still read, and are encrypted by
 *   {@link encryptIfPlain} or on the next write.
 * - Writes are crash-safe: data goes to a temporary file that is flushed to the disk and then
 *   renamed over the target (see atomicWrite.ts), so a crash or power cut never leaves a
 *   half-written file behind.
 * - The previous version is kept in `<file>.bak`. If the file is ever found damaged (not valid
 *   JSON, e.g. after a disk or sync-tool problem), it is set aside and the backup is used.
 */
export class JsonFileStore<T> {
  constructor(
    private readonly filePath: string,
    private readonly defaults: () => T,
    private readonly cipher?: StoreCipher,
  ) {}

  read(): T {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.defaults();
      throw error;
    }

    const parsed = parseJson(text);
    if (parsed === undefined) {
      this.backup('corrupt', 'was damaged (not valid JSON)');
      const restored = this.restoreFromBackup();
      return restored === undefined ? this.defaults() : restored;
    }
    return this.decode(parsed);
  }

  write(data: T): void {
    const json = JSON.stringify(data, null, 2);
    const content = this.cipher?.available
      ? JSON.stringify({ format: ENCRYPTED_FORMAT, version: 1, data: this.cipher.encrypt(json) } satisfies EncryptedEnvelope)
      : json;
    this.keepPreviousVersion();
    writeFileAtomic(this.filePath, content);
  }

  /** Decodes the parsed file content (decrypting it when it is an encrypted envelope). */
  private decode(parsed: unknown): T {
    if (!isEnvelope(parsed)) return parsed as T; // legacy plain file

    if (!this.cipher?.available) {
      throw new Error(`${path.basename(this.filePath)} is encrypted, but the system keychain is not available.`);
    }
    try {
      return JSON.parse(this.cipher.decrypt(parsed.data)) as T;
    } catch {
      // Typically a file copied from another user or machine: keep it and start fresh.
      this.backup('undecryptable', 'could not be decrypted with this user account');
      return this.defaults();
    }
  }

  private get backupPath(): string {
    return `${this.filePath}.bak`;
  }

  /**
   * Copies the current file to `.bak` before it is replaced. A damaged file never overwrites a
   * good backup, and the backup is encrypted like the file itself.
   */
  private keepPreviousVersion(): void {
    let current: string;
    try {
      current = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      return; // first write
    }
    const parsed = parseJson(current);
    if (parsed === undefined) return;
    // Never keep a readable copy of a plain file that is about to be encrypted.
    if (this.cipher?.available && !isEnvelope(parsed)) return;
    try {
      writeFileAtomic(this.backupPath, current);
    } catch (error) {
      console.warn(`[storage] Could not update the backup ${this.backupPath}:`, error);
    }
  }

  /** Reads `.bak` after the main file was found damaged, and puts it back in place. */
  private restoreFromBackup(): T | undefined {
    let text: string;
    try {
      text = fs.readFileSync(this.backupPath, 'utf8');
    } catch {
      return undefined;
    }
    const parsed = parseJson(text);
    if (parsed === undefined) return undefined;
    try {
      const data = this.decode(parsed);
      writeFileAtomic(this.filePath, text);
      console.warn(`[storage] ${this.filePath} was restored from its backup (${this.backupPath}).`);
      return data;
    } catch (error) {
      console.warn(`[storage] The backup ${this.backupPath} could not be used:`, error);
      return undefined;
    }
  }

  /** Rewrites a plain-text file (from an older version) encrypted. Returns `true` if it did. */
  encryptIfPlain(): boolean {
    if (!this.cipher?.available || !fs.existsSync(this.filePath)) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      return false; // read() will deal with a corrupt file
    }
    if (isEnvelope(parsed)) return false;
    this.write(parsed as T);
    return true;
  }

  /** Keeps an unreadable file next to the original for manual recovery. */
  private backup(suffix: string, reason: string): void {
    const backup = `${this.filePath}.${suffix}-${Date.now()}`;
    try {
      fs.copyFileSync(this.filePath, backup);
      console.warn(`[storage] ${this.filePath} ${reason}. A copy was saved to ${backup}.`);
    } catch (error) {
      console.warn(`[storage] ${this.filePath} ${reason}, and no copy could be saved:`, error);
    }
  }
}

/** Parsed JSON, or `undefined` for empty or invalid text. */
function parseJson(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}
