import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import type { IpcMainInvokeEvent, OpenDialogOptions, SaveDialogOptions } from 'electron';
import type { IpcArgs, IpcChannel, IpcResponse, IpcResult } from '../../src/shared/ipc';
import type { BridgeService } from '../bridge/BridgeService';
import { buildClaudeExtension, removeLegacyConfigEntries } from '../mcp/ClaudeConnector';
import type { ConnectionManager } from '../database/ConnectionManager';
import { errorMessage } from '../database/DatabaseDriver';
import type { HttpClient } from '../http/HttpClient';
import type { ImportService } from '../import/ImportService';
import type { SshManager } from '../ssh/SshManager';
import type { LocalTerminalManager } from '../terminal/LocalTerminalManager';
import { isLocalId } from '../../src/shared/localTerminal';
import type { ConnectionRepository } from '../storage/ConnectionRepository';
import { IMAGE_EXTENSIONS, readImageFile } from '../storage/images';
import type { RequestRepository } from '../storage/RequestRepository';
import type { SshCommandRepository } from '../storage/SshCommandRepository';
import type { SshHistoryRepository } from '../storage/SshHistoryRepository';
import { MAX_PRIVATE_KEY_LENGTH } from '../storage/SshServerRepository';
import type { SshServerRepository } from '../storage/SshServerRepository';
import type { TerminalTabsRepository } from '../storage/TerminalTabsRepository';
import { writeFileAtomic } from '../storage/atomicWrite';
import { NEST_EXPORT_EXTENSION } from '../transfer/nestArchive';
import type { TransferService } from '../transfer/TransferService';

export interface IpcServices {
  connections: ConnectionRepository;
  requests: RequestRepository;
  databases: ConnectionManager;
  http: HttpClient;
  imports: ImportService;
  sshServers: SshServerRepository;
  sshHistory: SshHistoryRepository;
  sshCommands: SshCommandRepository;
  ssh: SshManager;
  /** Local consoles (Command Prompt, PowerShell, the user's shell), shown as terminal tabs. */
  terminals: LocalTerminalManager;
  /** Open terminal tabs and their screens, restored at start. */
  terminalTabs: TerminalTabsRepository;
  bridge: BridgeService;
  /** Where Nest's compiled main-process files are, and its icon (for the Claude extension). */
  claudeExtension: { compiledDir: string; iconPath?: string };
  transfer: TransferService;
  /** Folder watched for JSON imports. */
  inboxDir: string;
  /** URL of the Vue dev server in development, used to validate IPC senders. */
  devServerUrl?: string;
}

type Handler<C extends IpcChannel> = (...args: IpcArgs<C>) => IpcResult<C> | Promise<IpcResult<C>>;

/**
 * Registers every channel of the IPC contract.
 *
 * Each handler is wrapped so that errors are returned as `{ ok: false, error }`
 * instead of being thrown across the bridge, and so that only our own pages can call it.
 */
export function registerIpcHandlers(services: IpcServices): void {
  const { connections, requests, databases, http, imports, inboxDir, sshServers, sshHistory, sshCommands, ssh, terminals, terminalTabs, bridge, claudeExtension, transfer } = services;

  const isTrustedSender = (event: IpcMainInvokeEvent): boolean => {
    const url = event.senderFrame?.url ?? '';
    if (url.startsWith('file://')) return true;
    return Boolean(services.devServerUrl && url.startsWith(services.devServerUrl));
  };

  function handle<C extends IpcChannel>(channel: C, handler: Handler<C>): void {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<IpcResponse<IpcResult<C>>> => {
      if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted IPC sender.' };
      try {
        const data = await handler(...(args as IpcArgs<C>));
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  const ownerWindow = (): BrowserWindow | undefined =>
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];

  /* App ---------------------------------------------------------------------- */

  handle('app:info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron ?? '',
    node: process.versions.node,
    chrome: process.versions.chrome ?? '',
    userDataPath: app.getPath('userData'),
  }));

  /* Saved connections -------------------------------------------------------- */

  handle('connections:list', () => connections.list());
  handle('connections:save', (connection) => connections.save(connection));
  handle('connections:delete', async (id) => {
    await databases.disconnect(id);
    connections.delete(id);
  });
  handle('connections:test', (connection) => databases.test(connection));

  /* Live database sessions --------------------------------------------------- */

  handle('db:connect', (id) => databases.connect(id));
  handle('db:disconnect', (id) => databases.disconnect(id));
  handle('db:schemas', (id) => databases.get(id).listSchemas());
  handle('db:tables', (id, schema) => databases.get(id).listTables(schema));
  handle('db:columns', (id, ref) => databases.get(id).listColumns(ref));
  handle('db:rows', (id, ref, page) => databases.get(id).getRows(ref, page));
  handle('db:query', (id, sql) => databases.get(id).executeScript(sql));
  handle('db:applyChanges', (id, ref, changes) => databases.get(id).applyChanges(ref, changes));
  handle('db:createTable', (id, ref, columns) => databases.get(id).createTable(ref, columns));
  handle('db:dropTable', (id, ref, kind) => databases.get(id).dropTable(ref, kind));
  handle('db:addColumn', (id, ref, column) => databases.get(id).addColumn(ref, column));
  handle('db:renameColumn', (id, ref, from, to) => databases.get(id).renameColumn(ref, from, to));
  handle('db:dropColumn', (id, ref, column) => databases.get(id).dropColumn(ref, column));

  /* Native dialogs ----------------------------------------------------------- */

  handle('dialog:openFile', async (options) => {
    const window = ownerWindow();
    const dialogOptions: OpenDialogOptions = {
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties: ['openFile'],
    };
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  handle('dialog:saveFile', async (options) => {
    const window = ownerWindow();
    const dialogOptions: SaveDialogOptions = {
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    };
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions);
    return result.canceled || !result.filePath ? null : result.filePath;
  });

  handle('dialog:openImage', async (title) => {
    const window = ownerWindow();
    const dialogOptions: OpenDialogOptions = {
      title: title || 'Choose an image',
      filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
      properties: ['openFile'],
    };
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    const filePath = result.canceled ? undefined : result.filePaths[0];
    return filePath ? readImageFile(filePath) : null;
  });

  /* HTTP client -------------------------------------------------------------- */

  handle('http:send', (payload) => http.send(payload));
  handle('http:cancel', (executionId) => http.cancel(executionId));
  handle('requests:load', () => requests.load());
  handle('requests:save', (store) => requests.save(store));

  /* JSON import -------------------------------------------------------------- */

  handle('import:json', (text, source) => imports.importText(text, source || 'pasted JSON'));
  handle('import:file', (filePath) => imports.importFile(filePath));
  handle('import:inboxPath', () => inboxDir);
  handle('import:openInbox', async () => {
    fs.mkdirSync(inboxDir, { recursive: true });
    const problem = await shell.openPath(inboxDir);
    if (problem) throw new Error(problem);
  });

  /* SSH ---------------------------------------------------------------------- */

  handle('ssh:list', () => sshServers.list());
  handle('ssh:save', (server) => sshServers.save(server));
  handle('ssh:delete', (id) => {
    ssh.disconnectServer(id);
    sshServers.delete(id);
    sshHistory.clear(id);
    sshCommands.clear(id);
  });
  handle('ssh:test', (server) => ssh.test(server));
  // Terminal tabs are SSH sessions or local consoles (`local:` ids); both share these channels.
  handle('ssh:connect', (serverId, sessionId, size) =>
    isLocalId(serverId) ? terminals.open(serverId, sessionId, size) : ssh.connect(serverId, sessionId, size),
  );
  handle('ssh:write', (sessionId, data) => (terminals.has(sessionId) ? terminals.write(sessionId, data) : ssh.write(sessionId, data)));
  handle('ssh:resize', (sessionId, size) => (terminals.has(sessionId) ? terminals.resize(sessionId, size) : ssh.resize(sessionId, size)));
  handle('ssh:disconnect', (sessionId) => (terminals.has(sessionId) ? terminals.close(sessionId) : ssh.disconnect(sessionId)));
  handle('terminal:profiles', () => terminals.profiles());
  handle('terminal:loadTabs', () => terminalTabs.load());
  handle('terminal:saveTabs', (state) => terminalTabs.save(state));
  handle('ssh:forgetHostKey', (server) => ssh.forgetHostKey(server));
  handle('ssh:checkKey', (privateKey, passphrase) => ssh.checkKey(privateKey, passphrase));
  handle('ssh:pickKeyFile', async () => {
    const window = ownerWindow();
    const sshDir = path.join(os.homedir(), '.ssh');
    const dialogOptions: OpenDialogOptions = {
      title: 'Choose a private key',
      defaultPath: fs.existsSync(sshDir) ? sshDir : os.homedir(),
      filters: [
        { name: 'All files', extensions: ['*'] },
        { name: 'Private keys', extensions: ['pem', 'key', 'ppk'] },
      ],
      properties: ['openFile', 'showHiddenFiles'],
    };
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    const filePath = result.canceled ? undefined : result.filePaths[0];
    return filePath ? readPrivateKeyFile(filePath) : null;
  });
  handle('ssh:history', (serverId) => sshHistory.list(serverId));
  handle('ssh:addHistory', (serverId, command) => sshHistory.add(serverId, command));
  handle('ssh:clearHistory', (serverId, command) => sshHistory.clear(serverId, command));
  handle('ssh:commands', (serverId) => sshCommands.list(serverId));
  handle('ssh:saveCommand', (serverId, command) => sshCommands.save(serverId, command));
  handle('ssh:deleteCommand', (serverId, id) => sshCommands.delete(serverId, id));

  /* Export / import of .nest files ----------------------------------------------- */

  handle('transfer:items', () => transfer.items());
  handle('transfer:export', async (selection, password) => {
    const text = transfer.exportText(selection, password); // checks the selection and password before asking where to save
    const window = ownerWindow();
    const dialogOptions: SaveDialogOptions = {
      title: 'Export to a .nest file',
      defaultPath: path.join(app.getPath('documents'), transfer.suggestedFileName(selection)),
      filters: [{ name: 'Nest export', extensions: [NEST_EXPORT_EXTENSION] }],
    };
    const result = window ? await dialog.showSaveDialog(window, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return null;
    const filePath = path.extname(result.filePath) ? result.filePath : `${result.filePath}.${NEST_EXPORT_EXTENSION}`;
    writeFileAtomic(filePath, text);
    return filePath;
  });
  handle('transfer:import', (text, password) => transfer.importText(text, password));

  /* Assistant bridge ----------------------------------------------------------- */

  handle('bridge:status', () => bridge.status());
  handle('bridge:configure', (changes) => bridge.configure(changes));
  handle('bridge:reply', (requestId, reply) => bridge.handleReply(requestId, reply));
  handle('bridge:saveClaudeExtension', async () => {
    const data = buildClaudeExtension({ ...claudeExtension, pipePath: bridge.pipePath, version: app.getVersion() });
    const window = ownerWindow();
    const dialogOptions: SaveDialogOptions = {
      title: 'Save the Nest extension for Claude',
      defaultPath: path.join(app.getPath('downloads'), 'nest.mcpb'),
      filters: [{ name: 'Claude extension', extensions: ['mcpb'] }],
    };
    const result = window ? await dialog.showSaveDialog(window, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return null;
    const filePath = path.extname(result.filePath) ? result.filePath : `${result.filePath}.mcpb`;
    writeFileAtomic(filePath, data);
    return { filePath, cleaned: removeLegacyConfigEntries() };
  });
}

/** Reads a private key file, rejecting files that are clearly not one. */
export function readPrivateKeyFile(filePath: string): { path: string; content: string } {
  const size = fs.statSync(filePath).size;
  if (size > MAX_PRIVATE_KEY_LENGTH) throw new Error('This file is too large to be a private key.');
  const content = fs.readFileSync(filePath, 'utf8');
  if (/^(ssh-|ecdsa-|sk-)[\w@.-]+ AAAA/.test(content.trim()) || filePath.toLowerCase().endsWith('.pub')) {
    throw new Error(`${path.basename(filePath)} is a public key. Choose the private key (the file without ".pub").`);
  }
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|^PuTTY-User-Key-File-/m.test(content)) {
    throw new Error(`${path.basename(filePath)} does not look like a private key (OpenSSH, PEM or PuTTY .ppk).`);
  }
  return { path: filePath, content };
}
