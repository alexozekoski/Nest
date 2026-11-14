import fs from 'node:fs';
import path from 'node:path';

/**
 * Crash-safe file writes.
 *
 * {@link writeFileAtomic} writes the new content to a temporary file, flushes it to the disk
 * (fsync) and only then renames it over the target. A crash, a killed process or a power cut
 * at any moment leaves either the complete old file or the complete new file, never a mix.
 */

/** Errors Windows reports while another program (OneDrive, an antivirus...) briefly holds the file. */
const RETRYABLE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** Waits between rename attempts: about 2 seconds in total. */
const RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 300, 400, 500, 500];

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Writes a file and flushes it to the disk before returning. */
export function writeFileDurable(file: string, data: string | Uint8Array): void {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Renames a file, retrying while another program briefly locks the target. */
export function renameWithRetry(from: string, to: string, delays: readonly number[] = RETRY_DELAYS_MS): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!RETRYABLE_CODES.has(code) || attempt >= delays.length) throw error;
      sleepSync(delays[attempt]);
    }
  }
}

/** Makes the rename itself durable (POSIX). Windows has no directory handles for this. */
function syncDirectory(dir: string): void {
  if (process.platform === 'win32') return;
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    /* not supported by this file system */
  }
}

/**
 * Replaces `file` with `data` atomically (see the module comment). When the file stays locked
 * by another program the write fails with a clear error and the file on disk is left unchanged;
 * it never falls back to writing the file in place.
 */
export function writeFileAtomic(file: string, data: string | Uint8Array, tempSuffix = '.tmp'): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${file}${tempSuffix}`;
  writeFileDurable(temp, data);
  try {
    renameWithRetry(temp, file);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      /* ignore */
    }
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(
      `Could not save ${path.basename(file)}${code ? ` (${code})` : ''}: the file is locked by another program, such as ` +
        'OneDrive or an antivirus. The file on disk was not changed; try again in a moment.',
    );
  }
  syncDirectory(dir);
}
