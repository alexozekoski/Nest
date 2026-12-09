import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRIDGE_COMMANDS } from '../../src/shared/bridge';
import { writeFileAtomic } from '../storage/atomicWrite';
import { createZip } from './zip';
import type { ZipEntry } from './zip';

/**
 * Nest's connector for the Claude desktop app, as a Claude extension file (`.mcpb`).
 *
 * The file is a ZIP with a `manifest.json` and Nest's MCP server (server.ts with the shared
 * bridge rules it uses). The user installs it in Claude (open the file, or drag it to Settings →
 * Extensions); Claude runs the server with the Node.js it ships with, on Windows, macOS and Linux.
 * The server talks to this Nest over its local channel (named pipe / Unix socket), whose path is
 * written into the manifest (`NEST_PIPE`).
 * Nest never edits Claude's own files.
 */

/** Compiled files the server needs, relative to `dist-electron/`. */
const SERVER_FILES = ['electron/mcp/server.js', 'src/shared/bridge.js', 'src/shared/defaults.js', 'src/shared/url.js'];

export interface ExtensionOptions {
  /** `dist-electron/` folder (inside app.asar in installed builds; it is read like a folder). */
  compiledDir: string;
  /** Local channel Nest listens on (see ../bridge/pipe.ts). */
  pipePath: string;
  version: string;
  /** Optional PNG icon shown by Claude. */
  iconPath?: string;
}

export function extensionManifest(options: Pick<ExtensionOptions, 'pipePath' | 'version'>, withIcon: boolean): Record<string, unknown> {
  return {
    manifest_version: '0.3',
    name: 'nest',
    display_name: 'Nest',
    version: options.version,
    description: 'Use the Nest app from Claude: HTTP requests, open database tabs, SSH terminals and local consoles.',
    long_description:
      'Connects Claude to the Nest desktop app while it runs. Saved requests can be read and changed, ' +
      'saved database connections cannot be read or changed, and SSH server passwords and keys are never shown. The Extension switches ' +
      'in Nest turn access on and off at once.',
    author: { name: 'Nest' },
    ...(withIcon ? { icon: 'icon.png' } : {}),
    server: {
      type: 'node',
      entry_point: 'electron/mcp/server.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/electron/mcp/server.js'],
        env: { NEST_PIPE: options.pipePath },
      },
    },
    tools: Object.entries(BRIDGE_COMMANDS).map(([command, info]) => ({ name: `nest_${command.replace(/\./g, '_')}`, description: info.description })),
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=18.0.0' } },
  };
}

/** The `.mcpb` file content. */
export function buildClaudeExtension(options: ExtensionOptions): Buffer {
  const entries: ZipEntry[] = SERVER_FILES.map((file) => ({
    name: file,
    data: fs.readFileSync(path.join(options.compiledDir, ...file.split('/'))),
  }));
  let withIcon = false;
  if (options.iconPath && fs.existsSync(options.iconPath)) {
    entries.push({ name: 'icon.png', data: fs.readFileSync(options.iconPath) });
    withIcon = true;
  }
  entries.unshift({ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(extensionManifest(options, withIcon), null, 2)}\n`) });
  return createZip(entries);
}

/* ---------------------------------------------------------------------------- */
/* Clean-up of the earlier approach, which added `mcpServers.nest` to Claude's    */
/* configuration file. Only that entry, written by Nest, is removed.              */
/* ---------------------------------------------------------------------------- */

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Places of `claude_desktop_config.json` on this OS (on Windows also inside Claude's MSIX package). */
export function claudeConfigPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  if (platform === 'win32') {
    const packages = path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Packages');
    return [
      ...listDir(packages)
        .filter((name) => /^Claude_[a-z0-9]+$/i.test(name))
        .map((name) => path.win32.join(packages, name, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json')),
      path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json'),
    ];
  }
  if (platform === 'darwin') return [path.posix.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  return [path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), 'Claude', 'claude_desktop_config.json')];
}

/**
 * Removes the `mcpServers.nest` entry an earlier version of Nest wrote, so it does not run next
 * to the extension. Other settings are kept; files that cannot be read are left alone.
 * Returns the files that were changed.
 */
export function removeLegacyConfigEntries(paths = claudeConfigPaths()): string[] {
  const changed: string[] = [];
  for (const file of paths) {
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    } catch {
      continue;
    }
    const servers = config?.mcpServers as Record<string, unknown> | undefined;
    const entry = servers?.nest as { env?: Record<string, unknown> } | undefined;
    // Only an entry that Nest wrote (it always sets NEST_BRIDGE).
    if (!servers || !entry || typeof entry.env?.NEST_BRIDGE !== 'string') continue;
    delete servers.nest;
    try {
      writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`);
      changed.push(file);
    } catch {
      /* leave it */
    }
  }
  return changed;
}
