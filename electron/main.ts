/**
 * Nest - Electron main process entry point.
 *
 * Responsibilities:
 *  - create the application window (secure defaults: context isolation + sandbox);
 *  - load the Vue renderer from the dev server (development) or from `dist/` (production);
 *  - wire the services (encrypted storage, database sessions, HTTP client, SSH, JSON import,
 *    .nest export / import) to IPC;
 *  - watch the import inbox and handle `--import <file.json>` on the command line;
 *  - run the assistant extension's local channel (named pipe / Unix socket, see docs/BRIDGE.md).
 */
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { APP_EVENT_CHANNEL } from '../src/shared/ipc';
import type { AppEvent } from '../src/shared/types';
import { BridgeService } from './bridge/BridgeService';
import { spawnElevated } from './terminal/elevated';
import { LocalTerminalManager } from './terminal/LocalTerminalManager';
import { TerminalTabsRepository } from './storage/TerminalTabsRepository';
import { bridgePipePath } from './bridge/pipe';
import { ConnectionManager } from './database/ConnectionManager';
import { errorMessage } from './database/DatabaseDriver';
import { HttpClient } from './http/HttpClient';
import { InboxWatcher } from './import/InboxWatcher';
import { describeSummary, ImportService } from './import/ImportService';
import { registerIpcHandlers } from './ipc/registerIpcHandlers';
import { KnownHosts } from './ssh/KnownHosts';
import { SshManager } from './ssh/SshManager';
import { ConnectionRepository } from './storage/ConnectionRepository';
import { migrateLegacyData } from './storage/migrateLegacyData';
import { RequestRepository } from './storage/RequestRepository';
import { SshCommandRepository } from './storage/SshCommandRepository';
import { SshHistoryRepository } from './storage/SshHistoryRepository';
import { SshServerRepository } from './storage/SshServerRepository';
import { createSafeStorageCipher } from './storage/StoreCipher';
import { TransferService } from './transfer/TransferService';

const APP_ID = 'app.nest.desktop';
const devServerUrl = process.env.VUE_DEV_SERVER_URL;
const isDevelopment = Boolean(devServerUrl);

if (isDevelopment) {
  // The dev server needs eval-based source maps, which trigger CSP warnings in development only.
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
}

let mainWindow: BrowserWindow | null = null;
let connectionManager: ConnectionManager | null = null;
let importService: ImportService | null = null;
let inboxWatcher: InboxWatcher | null = null;
let sshManager: SshManager | null = null;
let localTerminals: LocalTerminalManager | null = null;
let sshHistoryStore: SshHistoryRepository | null = null;
let terminalTabsStore: TerminalTabsRepository | null = null;
let bridge: BridgeService | null = null;

/* Events for the renderer are queued until its page has loaded. */
let rendererReady = false;
const pendingEvents: AppEvent[] = [];

function emitToRenderer(event: AppEvent): void {
  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
    mainWindow.webContents.send(APP_EVENT_CHANNEL, event);
  } else {
    pendingEvents.push(event);
  }
}

/** Sends an event only if the renderer can receive it now (bridge commands are never queued). */
function sendToRendererNow(event: AppEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady) return false;
  mainWindow.webContents.send(APP_EVENT_CHANNEL, event);
  return true;
}

function flushPendingEvents(): void {
  while (pendingEvents.length && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(APP_EVENT_CHANNEL, pendingEvents.shift());
  }
}

/**
 * Folder watched for JSON imports:
 *  - `NEST_INBOX` when set;
 *  - `<project>/inbox` in development;
 *  - `<userData>/inbox` in the installed app.
 */
function resolveInboxDir(): string {
  if (process.env.NEST_INBOX) return path.resolve(process.env.NEST_INBOX);
  return isDevelopment ? path.join(app.getAppPath(), 'inbox') : path.join(app.getPath('userData'), 'inbox');
}

/**
 * Local channel of the assistant extension (see bridge/pipe.ts):
 *  - `NEST_PIPE` when set;
 *  - otherwise derived from `<project>/bridge` in development, `<userData>/bridge` installed
 *    (only as a key: no folder is created).
 */
function resolveBridgePipe(): string {
  if (process.env.NEST_PIPE) return process.env.NEST_PIPE;
  return bridgePipePath(isDevelopment ? path.join(app.getAppPath(), 'bridge') : path.join(app.getPath('userData'), 'bridge'));
}

/** Imports every file passed as `--import <file>` or `--import=<file>`. */
function importFromArgs(argv: string[], workingDirectory: string): void {
  const files: string[] = [];
  argv.forEach((arg, i) => {
    if (arg === '--import' && argv[i + 1]) files.push(argv[i + 1]);
    else if (arg.startsWith('--import=')) files.push(arg.slice('--import='.length));
  });
  for (const file of files) {
    const fullPath = path.resolve(workingDirectory, file);
    try {
      const summary = importService!.importFile(fullPath);
      console.log(`[import] ${fullPath}: ${describeSummary(summary)}.`);
      emitToRenderer({ type: 'import-applied', summary });
    } catch (error) {
      console.error(`[import] ${fullPath}:\n${errorMessage(error)}`);
      emitToRenderer({ type: 'import-failed', source: path.basename(fullPath), error: errorMessage(error) });
    }
  }
}

/** The window is created hidden; it is revealed on first paint or by this safety-net delay. */
const REVEAL_FALLBACK_MS = 4000;
/** In development the dev server may not answer yet: retry loading a few times. */
const DEV_LOAD_RETRIES = 10;

// Never fail silently: print main-process errors in the terminal and show them to the user.
process.on('uncaughtException', (error) => {
  console.error('[main] Uncaught exception:', error);
  if (app.isReady()) dialog.showErrorBox('Nest — unexpected error', error.stack ?? String(error));
});
process.on('unhandledRejection', (reason) => console.error('[main] Unhandled promise rejection:', reason));

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 620,
    title: 'Nest',
    backgroundColor: '#0b0f14',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const window = mainWindow;
  const { webContents } = window;

  let revealed = false;
  const reveal = (reason: string) => {
    if (revealed || window.isDestroyed()) return;
    revealed = true;
    console.log(`[window] Showing window (${reason}).`);
    window.show();
  };
  window.once('ready-to-show', () => reveal('first paint'));
  // Safety net: a page that never paints (load error, crash) must not leave an invisible window.
  const revealTimer = setTimeout(() => reveal(`no first paint after ${REVEAL_FALLBACK_MS} ms`), REVEAL_FALLBACK_MS);
  window.on('closed', () => {
    clearTimeout(revealTimer);
    mainWindow = null;
  });

  /* Diagnostics: report loading problems in the terminal instead of failing silently. */
  let retries = 0;
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 /* ERR_ABORTED: superseded by another load */) return;
    console.error(`[window] Failed to load ${validatedURL}: ${errorDescription} (${errorCode}).`);
    if (devServerUrl && retries < DEV_LOAD_RETRIES) {
      retries++;
      console.error(`[window] Retrying in 1.5 s (${retries}/${DEV_LOAD_RETRIES}). Is the Vue dev server running?`);
      setTimeout(() => {
        if (!window.isDestroyed()) void window.loadURL(devServerUrl);
      }, 1500);
      return;
    }
    reveal('load failed');
  });
  webContents.on('did-start-loading', () => {
    rendererReady = false;
    // A (re)loaded page has no terminal tabs: close the SSH sessions the previous page had open.
    sshManager?.disconnectAll();
    localTerminals?.closeAll();
    bridge?.rendererReset();
  });
  webContents.on('did-finish-load', () => {
    console.log(`[window] Loaded ${webContents.getURL()}`);
    rendererReady = true;
    flushPendingEvents();
  });
  webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`[window] Preload script failed (${preloadPath}):`, error);
  });
  webContents.on('render-process-gone', (_event, details) => {
    console.error(`[window] Renderer process gone: ${details.reason} (exit code ${details.exitCode}).`);
    reveal('renderer crashed');
  });
  window.on('unresponsive', () => console.error('[window] The window is not responding.'));
  if (isDevelopment) {
    // Mirror renderer warnings and errors in the terminal.
    webContents.on('console-message', (event) => {
      if (event.level === 'error' || event.level === 'warning') {
        console.log(`[renderer:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`);
      }
    });
  }

  // Links with target="_blank" open in the default browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // The app is a single page: block any navigation away from it.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) event.preventDefault();
  });

  if (devServerUrl) {
    console.log(`[window] Loading the Vue dev server at ${devServerUrl}`);
    void window.loadURL(devServerUrl);
    webContents.openDevTools({ mode: 'detach' });
  } else {
    // __dirname is dist-electron/electron; the renderer build lives in dist/.
    void window.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'Open Data Folder',
          click: () => void shell.openPath(app.getPath('userData')),
        },
        {
          label: 'Open Import Inbox',
          click: () => void shell.openPath(resolveInboxDir()),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* --------------------------------------------------------------------------- */
/*                                   Lifecycle                                  */
/* --------------------------------------------------------------------------- */

// Only one instance: a second launch brings the existing window to the front.
if (!app.requestSingleInstanceLock()) {
  console.log('[main] Nest is already running; focusing the existing window.');
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    // `Nest --import file.json` while the app is open imports into this instance.
    if (importService) importFromArgs(argv, workingDirectory);
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

  // Data saved under a previous app name (Drove, Conduit) is copied before the app is ready,
  // while Chromium has not created this folder's "Local State" (the encryption key) yet.
  try {
    const copied = migrateLegacyData(app.getPath('userData'), app.getPath('appData'));
    if (copied.length) console.log(`[storage] Copied ${copied.join(', ')} from the data folder of the previous app name.`);
  } catch (error) {
    console.warn('[storage] Could not copy data from the previous app folder:', error);
  }

  void app.whenReady().then(() => {
    const userData = app.getPath('userData');

    // Every data file is encrypted with the OS keychain (DPAPI on Windows).
    const cipher = createSafeStorageCipher();
    if (!cipher.available) console.warn('[storage] No system keychain available: data files are stored unencrypted.');
    const connections = new ConnectionRepository(path.join(userData, 'connections.json'), cipher);
    const requests = new RequestRepository(path.join(userData, 'requests.json'), cipher);
    const sshServers = new SshServerRepository(path.join(userData, 'ssh-servers.json'), cipher);
    const sshHistory = new SshHistoryRepository(path.join(userData, 'ssh-history.json'), cipher);
    sshHistoryStore = sshHistory;
    const sshCommands = new SshCommandRepository(path.join(userData, 'ssh-commands.json'), cipher);
    const knownHosts = new KnownHosts(path.join(userData, 'ssh-known-hosts.json'), cipher);
    const terminalTabs = new TerminalTabsRepository(path.join(userData, 'terminal-tabs.json'), cipher);
    terminalTabsStore = terminalTabs;
    for (const [file, store] of [
      ['connections.json', connections],
      ['requests.json', requests],
      ['ssh-servers.json', sshServers],
      ['ssh-history.json', sshHistory],
      ['ssh-commands.json', sshCommands],
      ['ssh-known-hosts.json', knownHosts],
    ] as const) {
      try {
        if (store.encryptAtRest()) console.log(`[storage] ${file} is now encrypted.`);
      } catch (error) {
        console.error(`[storage] Could not encrypt ${file}:`, error);
      }
    }

    connectionManager = new ConnectionManager((id) => connections.get(id));
    importService = new ImportService(connections, requests);
    sshManager = new SshManager(sshServers, knownHosts, emitToRenderer);
    localTerminals = new LocalTerminalManager(emitToRenderer, {
      elevate: (shell, size, cwd) =>
        spawnElevated(shell, size, cwd, { execPath: process.execPath, helperPath: path.join(__dirname, 'terminal', 'elevatedHost.js') }),
    });
    const inboxDir = resolveInboxDir();
    bridge = new BridgeService({
      pipePath: resolveBridgePipe(),
      settingsFile: path.join(userData, 'bridge-settings.json'),
      version: app.getVersion(),
      sendToRenderer: sendToRendererNow,
      notify: emitToRenderer,
    });

    registerIpcHandlers({
      connections,
      requests,
      databases: connectionManager,
      http: new HttpClient(),
      imports: importService,
      sshServers,
      sshHistory,
      sshCommands,
      ssh: sshManager,
      terminals: localTerminals,
      terminalTabs,
      bridge,
      claudeExtension: { compiledDir: path.join(__dirname, '..'), iconPath: path.join(app.getAppPath(), 'build', 'icon.png') },
      transfer: new TransferService({ connections, requests, sshServers, sshCommands, knownHosts, appVersion: app.getVersion() }),
      inboxDir,
      devServerUrl,
    });

    buildMenu();
    createWindow();

    importFromArgs(process.argv, process.cwd());
    inboxWatcher = new InboxWatcher(inboxDir, importService, emitToRenderer);
    inboxWatcher.start();
    void bridge.start();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    inboxWatcher?.stop();
    void bridge?.stop();
    sshManager?.disconnectAll();
    localTerminals?.closeAll();
    try {
      sshHistoryStore?.flush(); // the history is saved with a short delay; write what is pending
      terminalTabsStore?.flush();
    } catch (error) {
      console.error('[storage] Could not save the SSH command history:', error);
    }
    void connectionManager?.disconnectAll();
  });
}
