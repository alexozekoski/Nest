/**
 * Typed IPC contract between the renderer and the Electron main process.
 *
 * Every channel is declared once here. The main process registers a handler for each
 * channel (see `electron/ipc/registerIpcHandlers.ts`), the preload script forwards calls
 * (see `electron/preload.ts`) and the renderer calls them through `src/api`.
 *
 * Handlers never throw across the bridge: results are wrapped in {@link IpcResponse}
 * so the renderer receives clean error messages.
 */
import type { LocalProfile } from './localTerminal';
import type {
  AppEvent,
  SavedTerminalTabs,
  AppInfo,
  BridgeReply,
  BridgeScope,
  BridgeStatus,
  ChangeSummary,
  ClaudeExtensionSaved,
  ColumnDefinition,
  ColumnInfo,
  ConnectionConfig,
  FileDialogOptions,
  HttpResponseData,
  PickedImage,
  ImportSummary,
  HttpSendPayload,
  PageRequest,
  QueryResult,
  RequestStore,
  RowChangeSet,
  SshKeyFile,
  SshKeyInfo,
  SshSavedCommand,
  SshServerConfig,
  SshSessionInfo,
  TableInfo,
  TablePage,
  TableRef,
  TerminalSize,
  TransferImportSummary,
  TransferItems,
  TransferSelection,
} from './types';

export interface IpcContract {
  /* App */
  'app:info': () => AppInfo;

  /* Saved connections */
  'connections:list': () => ConnectionConfig[];
  'connections:save': (connection: ConnectionConfig) => ConnectionConfig;
  'connections:delete': (id: string) => void;
  /** Opens a temporary connection and returns the server version. */
  'connections:test': (connection: ConnectionConfig) => string;

  /* Live database sessions */
  /** Connects a saved connection and returns the server version. */
  'db:connect': (connectionId: string) => string;
  'db:disconnect': (connectionId: string) => void;
  'db:schemas': (connectionId: string) => string[];
  'db:tables': (connectionId: string, schema: string) => TableInfo[];
  'db:columns': (connectionId: string, ref: TableRef) => ColumnInfo[];
  'db:rows': (connectionId: string, ref: TableRef, page: PageRequest) => TablePage;
  /** Runs one or more SQL statements and returns one result per statement. */
  'db:query': (connectionId: string, sql: string) => QueryResult[];
  'db:applyChanges': (connectionId: string, ref: TableRef, changes: RowChangeSet) => ChangeSummary;
  'db:createTable': (connectionId: string, ref: TableRef, columns: ColumnDefinition[]) => void;
  'db:dropTable': (connectionId: string, ref: TableRef, kind: 'table' | 'view') => void;
  'db:addColumn': (connectionId: string, ref: TableRef, column: ColumnDefinition) => void;
  'db:renameColumn': (connectionId: string, ref: TableRef, from: string, to: string) => void;
  'db:dropColumn': (connectionId: string, ref: TableRef, column: string) => void;

  /* Native dialogs */
  'dialog:openFile': (options: FileDialogOptions) => string | null;
  'dialog:saveFile': (options: FileDialogOptions) => string | null;
  /** Lets the user pick an image (PNG, JPEG, WebP, GIF, SVG, ICO, BMP; up to 5 MB). */
  'dialog:openImage': (title?: string) => PickedImage | null;

  /* HTTP client */
  'http:send': (payload: HttpSendPayload) => HttpResponseData;
  'http:cancel': (executionId: string) => void;
  'requests:load': () => RequestStore;
  'requests:save': (store: RequestStore) => void;

  /* JSON import (see docs/IMPORT_FORMAT.md) */
  /** Imports JSON text (requests, collections and/or connections). */
  'import:json': (text: string, source: string) => ImportSummary;
  /** Imports a JSON file from disk. */
  'import:file': (filePath: string) => ImportSummary;
  /** Folder watched for `.json` files to import automatically. */
  'import:inboxPath': () => string;
  'import:openInbox': () => void;

  /* SSH (output arrives as `ssh-data` / `ssh-closed` events) */
  'ssh:list': () => SshServerConfig[];
  'ssh:save': (server: SshServerConfig) => SshServerConfig;
  /** Deletes a server, closing its sessions and clearing its command history. */
  'ssh:delete': (id: string) => void;
  /** Logs in with a throw-away session and describes the result. */
  'ssh:test': (server: SshServerConfig) => string;
  /** Opens an interactive shell. The renderer chooses the session id. */
  'ssh:connect': (serverId: string, sessionId: string, size: TerminalSize) => SshSessionInfo;
  'ssh:write': (sessionId: string, data: string) => void;
  'ssh:resize': (sessionId: string, size: TerminalSize) => void;
  'ssh:disconnect': (sessionId: string) => void;
  /** Local consoles available on this computer (each also as administrator). */
  'terminal:profiles': () => LocalProfile[];
  /** Terminal tabs that were open, with their screen text (restored at start). */
  'terminal:loadTabs': () => SavedTerminalTabs;
  'terminal:saveTabs': (state: SavedTerminalTabs) => void;
  /** Forgets the saved host key of the server's host and port. Returns `true` if one was saved. */
  'ssh:forgetHostKey': (server: SshServerConfig) => boolean;
  /** Lets the user pick a private key file and returns its text. */
  'ssh:pickKeyFile': () => SshKeyFile | null;
  /** Validates a private key (and passphrase). */
  'ssh:checkKey': (privateKey: string, passphrase?: string) => SshKeyInfo;
  /** Remembered commands of a server, oldest first. */
  'ssh:history': (serverId: string) => string[];
  'ssh:addHistory': (serverId: string, command: string) => string[];
  /** Clears the whole history of a server, or one command when given. */
  'ssh:clearHistory': (serverId: string, command?: string) => string[];
  /** Saved commands of a server (new servers start with a default list). */
  'ssh:commands': (serverId: string) => SshSavedCommand[];
  /** Adds a saved command, or updates the one with the same id. */
  'ssh:saveCommand': (serverId: string, command: { id?: string; name: string; command: string }) => SshSavedCommand[];
  'ssh:deleteCommand': (serverId: string, id: string) => SshSavedCommand[];

  /* Export / import of encrypted .nest files */
  /** Collections, connections and SSH servers that can be exported (names only). */
  'transfer:items': () => TransferItems;
  /**
   * Asks where to save, then writes an encrypted .nest file with the chosen items: with Nest's
   * built-in key, or with `password` when one is given. Returns its path, or null if cancelled.
   */
  'transfer:export': (selection: TransferSelection, password?: string | null) => string | null;
  /** Imports the text of a .nest file (`password` only for files exported with one). */
  'transfer:import': (text: string, password?: string | null) => TransferImportSummary;

  /* Assistant bridge (see docs/BRIDGE.md; commands arrive as `bridge-request` events) */
  'bridge:status': () => BridgeStatus;
  /** Turns the bridge or some of its areas on or off. */
  'bridge:configure': (changes: { enabled?: boolean; scopes?: Partial<Record<BridgeScope, boolean>> }) => BridgeStatus;
  /** Answer to a `bridge-request` event. */
  'bridge:reply': (requestId: string, reply: BridgeReply) => void;
  /** Asks where to save, then writes Nest's Claude extension (`nest.mcpb`). Null if cancelled. */
  'bridge:saveClaudeExtension': () => ClaudeExtensionSaved | null;
}

/** Channel used by the main process to push {@link AppEvent}s to the renderer. */
export const APP_EVENT_CHANNEL = 'nest:event';

export type IpcChannel = keyof IpcContract;
export type IpcArgs<C extends IpcChannel> = Parameters<IpcContract[C]>;
export type IpcResult<C extends IpcChannel> = ReturnType<IpcContract[C]>;

/** Envelope used for every IPC reply. */
export type IpcResponse<T> = { ok: true; data: T } | { ok: false; error: string };

/** API exposed on `window.nest` by the preload script. */
export interface NestBridge {
  /** Operating system, e.g. `win32`, `darwin` or `linux`. */
  readonly platform: string;
  invoke<C extends IpcChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResponse<IpcResult<C>>>;
  /** Subscribes to events pushed by the main process. Returns an unsubscribe function. */
  onEvent(listener: (event: AppEvent) => void): () => void;
}
