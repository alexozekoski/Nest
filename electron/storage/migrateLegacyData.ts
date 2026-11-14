import fs from 'node:fs';
import path from 'node:path';

/** Names the app used before, newest first. Their data folders are migrated. */
export const LEGACY_APP_NAMES = ['Drove', 'Conduit'];

/** Files Nest keeps in its data folder. */
export const DATA_FILES = ['connections.json', 'requests.json', 'ssh-servers.json', 'ssh-history.json', 'ssh-known-hosts.json'];

/**
 * Chromium's "Local State" file holds the key Electron's `safeStorage` encrypts with (itself
 * protected by the operating system, e.g. DPAPI on Windows). Encrypted data files can only be
 * read with the same key, so it moves together with them.
 */
const KEY_FILE = 'Local State';

/**
 * Copies saved data from the data folder of a previous app name (e.g. `%APPDATA%\Drove`, then
 * `%APPDATA%\Conduit`) into the current one (e.g. `%APPDATA%\Nest`).
 *
 * Must run **before the app is ready**: Chromium reads "Local State" during start-up, so it can
 * only be copied while the new folder does not have one yet. Files are copied, not moved (the
 * old folder stays as a backup), and nothing that already exists in the new folder is replaced.
 * Only the newest previous folder that has data is used.
 *
 * @returns The names of the files that were copied.
 */
export function migrateLegacyData(userDataDir: string, appDataDir: string, legacyNames = LEGACY_APP_NAMES): string[] {
  for (const legacyName of legacyNames) {
    const legacyDir = path.join(appDataDir, legacyName);
    if (path.resolve(legacyDir) === path.resolve(userDataDir)) continue;
    const available = DATA_FILES.filter((file) => fs.existsSync(path.join(legacyDir, file)));
    if (!available.length) continue;

    const copied: string[] = [];
    const missing = available.filter((file) => !fs.existsSync(path.join(userDataDir, file)));
    if (!missing.length) return copied; // already migrated (or the new folder has its own data)
    fs.mkdirSync(userDataDir, { recursive: true });
    const keySource = path.join(legacyDir, KEY_FILE);
    const keyTarget = path.join(userDataDir, KEY_FILE);
    if (fs.existsSync(keySource) && !fs.existsSync(keyTarget)) {
      fs.copyFileSync(keySource, keyTarget);
      copied.push(KEY_FILE);
    }
    for (const file of missing) {
      fs.copyFileSync(path.join(legacyDir, file), path.join(userDataDir, file));
      copied.push(file);
    }
    return copied;
  }
  return [];
}
