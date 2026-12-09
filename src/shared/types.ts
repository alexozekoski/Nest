/**
 * Domain types shared by the Electron main process and the Vue renderer.
 *
 * This file must only contain types (no runtime code), so it can be imported with
 * `import type` from both sides, including the sandboxed preload script.
 */

/* -------------------------------------------------------------------------- */
/*                                  Database                                  */
/* -------------------------------------------------------------------------- */

/** Database engines supported by Nest. */
export type DatabaseType = 'sqlite' | 'postgres' | 'mysql';

/** A saved database connection profile. */
export interface ConnectionConfig {
  /** Stable unique identifier. */
  id: string;
  /** Display name shown in the explorer. */
  name: string;
  type: DatabaseType;
  /** Accent color (hex) shown next to the connection. */
  color?: string;
  /** Thumbnail chosen by the user (small PNG/JPEG/WebP/GIF data URL), shown instead of the engine icon. */
  logo?: string;

  /* Network engines (PostgreSQL / MySQL) */
  host?: string;
  port?: number;
  user?: string;
  /** Plain-text password while in memory. The file it is saved in is encrypted (see StoreCipher). */
  password?: string;
  /** Default database to connect to. */
  database?: string;
  /** Use TLS. Certificates are not verified, which suits self-signed cloud databases. */
  ssl?: boolean;

  /* SQLite */
  /** Absolute path of the SQLite database file. */
  filePath?: string;

  /** ISO timestamps. */
  createdAt: string;
  updatedAt: string;
}

/** A table or view inside a schema. */
export interface TableInfo {
  name: string;
  type: 'table' | 'view';
  /** Number of rows, when the engine can tell cheaply; `null`/absent when unknown. */
  rowCount?: number | null;
  /** `true` for an exact count (SQLite, MyISAM); `false` for an estimate from statistics. */
  rowCountExact?: boolean;
  /** Disk space used by the table and its indexes, in bytes, when known. */
  sizeBytes?: number | null;
}

/** Column metadata as reported by the database. */
export interface ColumnInfo {
  name: string;
  /** Engine-specific type, e.g. `varchar(255)` or `INTEGER`. */
  type: string;
  nullable: boolean;
  /** Default value expression, or `null` when there is none. */
  defaultValue: string | null;
  primaryKey: boolean;
  /** Extra engine-specific information, e.g. `auto_increment` or `identity`. */
  extra?: string;
}

/** Definition used to create a column (CREATE TABLE / ALTER TABLE ADD COLUMN). */
export interface ColumnDefinition {
  name: string;
  /** Raw SQL type, e.g. `INTEGER`, `varchar(120)`, `INT AUTO_INCREMENT`. */
  type: string;
  nullable: boolean;
  /** Raw SQL default expression, e.g. `0`, `'draft'` or `CURRENT_TIMESTAMP`. */
  defaultValue?: string;
  /** Part of the primary key (only used by CREATE TABLE). */
  primaryKey?: boolean;
}

/** Fully qualified reference to a table. SQLite uses the schema name `main`. */
export interface TableRef {
  schema: string;
  table: string;
}

/** Result of one SQL statement. Rows are arrays so duplicate column names are kept. */
export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  /** Rows changed by INSERT / UPDATE / DELETE, or `null` for statements that return rows. */
  affectedRows: number | null;
  /** Leading SQL keyword, e.g. `SELECT` or `UPDATE`. */
  command: string;
  /** Execution time. For multi-statement batches on server engines this is the batch total. */
  durationMs: number;
  /** `true` when the row list was cut to protect the UI. */
  truncated: boolean;
}

/** Sorting and pagination options when browsing table data. */
export interface PageRequest {
  offset: number;
  limit: number;
  orderBy?: { column: string; direction: 'asc' | 'desc' };
}

/** One page of table data. Row values are in the same order as `columns`. */
export interface TablePage {
  columns: ColumnInfo[];
  rows: unknown[][];
  totalRows: number;
  offset: number;
  limit: number;
}

/**
 * Identifies one row: primary-key values when the table has a primary key,
 * otherwise every original column value.
 */
export type RowKey = Record<string, unknown>;

/** Pending edits from the data grid, applied atomically in a single transaction. */
export interface RowChangeSet {
  inserts: Record<string, unknown>[];
  updates: { key: RowKey; values: Record<string, unknown> }[];
  deletes: RowKey[];
}

/** Summary returned after a change set has been committed. */
export interface ChangeSummary {
  inserted: number;
  updated: number;
  deleted: number;
}

/* -------------------------------------------------------------------------- */
/*                                    HTTP                                    */
/* -------------------------------------------------------------------------- */

/**
 * `QUERY` is the safe, idempotent method that carries a body (IETF "The HTTP QUERY Method"):
 * like GET, but the query goes in the request body instead of the URL.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'QUERY' | 'HEAD' | 'OPTIONS';

/** A key/value row used for query params, headers and form bodies. */
export interface KeyValuePair {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
}

export type BodyMode = 'none' | 'json' | 'text' | 'xml' | 'form-urlencoded' | 'multipart';

export interface RequestBody {
  mode: BodyMode;
  /** Raw text for the json / text / xml modes. */
  raw: string;
  /** Fields for the form-urlencoded / multipart modes. */
  form: KeyValuePair[];
}

export type AuthType = 'none' | 'bearer' | 'basic';

export interface RequestAuth {
  type: AuthType;
  token: string;
  username: string;
  password: string;
}

export interface RequestSettings {
  /** Abort the request after this many milliseconds. `0` disables the timeout. */
  timeoutMs: number;
  followRedirects: boolean;
}

/** A saved HTTP request. */
export interface HttpRequestDefinition {
  id: string;
  name: string;
  /** Owning collection, or `null` for a standalone request. */
  collectionId: string | null;
  method: HttpMethod;
  /** Full URL including the query string (kept in sync with `params`). */
  url: string;
  /** Query parameters. Disabled rows are kept here but left out of the URL. */
  params: KeyValuePair[];
  headers: KeyValuePair[];
  body: RequestBody;
  auth: RequestAuth;
  settings: RequestSettings;
  createdAt: string;
  updatedAt: string;
}

/** A named folder of requests. */
export interface RequestCollection {
  id: string;
  name: string;
  createdAt: string;
}

/** Everything persisted for the HTTP client. */
export interface RequestStore {
  collections: RequestCollection[];
  requests: HttpRequestDefinition[];
}

/** What the renderer sends to the main process to execute a request. */
export interface HttpSendPayload {
  /** Unique id of this execution, used to cancel it. */
  executionId: string;
  method: HttpMethod;
  url: string;
  headers: KeyValuePair[];
  body: RequestBody;
  auth: RequestAuth;
  settings: RequestSettings;
}

export interface HttpResponseData {
  status: number;
  statusText: string;
  /** Response headers in received order. */
  headers: [string, string][];
  /** Body as UTF-8 text, or base64 for binary content. */
  body: string;
  bodyEncoding: 'utf8' | 'base64';
  contentType: string;
  sizeBytes: number;
  durationMs: number;
  /** Final URL after redirects. */
  url: string;
  redirected: boolean;
}

/* -------------------------------------------------------------------------- */
/*                                    Misc                                    */
/* -------------------------------------------------------------------------- */

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electron: string;
  node: string;
  chrome: string;
  userDataPath: string;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface FileDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: FileFilter[];
}

/* -------------------------------------------------------------------------- */
/*                                 JSON import                                */
/* -------------------------------------------------------------------------- */

/** What a JSON import changed. Items with the same id or name are updated, not duplicated. */
export interface ImportSummary {
  /** Where the JSON came from, e.g. `inbox/users.json`, a file name or `pasted JSON`. */
  source: string;
  connections: { created: number; updated: number };
  collections: { created: number };
  requests: { created: number; updated: number };
  /** Ids of the imported requests, in input order. */
  requestIds: string[];
  /** Ids of the imported connections, in input order. */
  connectionIds: string[];
  /** Non-blocking notes, e.g. Postman features that could not be imported. */
  warnings: string[];
}

/** Events pushed from the main process to the renderer. */
export type AppEvent =
  | { type: 'import-applied'; summary: ImportSummary }
  | { type: 'import-failed'; source: string; error: string }
  /** Output of an SSH shell session (stdout and stderr, UTF-8 decoded). */
  | { type: 'ssh-data'; sessionId: string; data: string }
  /** The SSH session ended; `reason` is set when it ended because of an error. */
  | { type: 'ssh-closed'; sessionId: string; reason?: string }
  /** A bridge command for the renderer to run; it answers with the `bridge:reply` channel. */
  | { type: 'bridge-request'; requestId: string; command: string; args: Record<string, unknown> }
  /** A bridge command finished (or was refused); shown in the Bridge panel. */
  | { type: 'bridge-activity'; activity: BridgeActivity }
  /** The bridge was turned on or off, or its areas changed. */
  | { type: 'bridge-status'; status: BridgeStatus };

/** An image picked with the `dialog:openImage` channel. */
export interface PickedImage {
  /** File name, e.g. `logo.png`. */
  name: string;
  /** The file as a `data:image/...;base64,` URL. */
  dataUrl: string;
}

/* SSH ------------------------------------------------------------------------- */

export type SshAuthMethod = 'password' | 'key';

/** A saved SSH server. Stored encrypted (see StoreCipher), private key and passphrase included. */
export interface SshServerConfig {
  id: string;
  name: string;
  host: string;
  /** Default 22. */
  port: number;
  username: string;
  auth: SshAuthMethod;
  /** Password for `auth: 'password'` (also answers keyboard-interactive prompts). */
  password?: string;
  /** Private key text (OpenSSH, PEM or PuTTY .ppk), pasted or loaded from a file. */
  privateKey?: string;
  /** File the key was loaded from, for display only: the key text itself is what is used. */
  privateKeyFile?: string;
  /** Passphrase of an encrypted private key. */
  passphrase?: string;
  /** Accent color (hex). */
  color?: string;
  /** Thumbnail chosen by the user (small PNG data URL). */
  logo?: string;
  createdAt: string;
  updatedAt: string;
}

/** Terminal size in characters. */
export interface TerminalSize {
  cols: number;
  rows: number;
}

/** Returned when an SSH shell session opens. */
/** A terminal tab saved so it comes back when Nest starts again. */
export interface SavedTerminalTab {
  id: string;
  /** Saved server id, or a local console (`local:cmd`...). */
  serverId: string;
  /** What the screen and scrollback showed, as plain text. */
  screen: string;
}

export interface SavedTerminalTabs {
  tabs: SavedTerminalTab[];
  activeId: string | null;
}

export interface SshSessionInfo {
  sessionId: string;
  serverId: string;
  /** Server host key fingerprint, OpenSSH style (`SHA256:...`). */
  fingerprint: string;
  keyType: string;
  /** `true` the first time Nest connects to this host and port (the key was just saved). */
  newHostKey: boolean;
}

/** A private key read from disk with `ssh:pickKeyFile`. */
export interface SshKeyFile {
  path: string;
  content: string;
}

/** A command saved for an SSH server, run from the terminal's side panel. */
export interface SshSavedCommand {
  id: string;
  /** Short label, e.g. "Files by size". */
  name: string;
  /** One line of shell, e.g. `ls -lhS`. */
  command: string;
}

/** Description of a valid private key. */
export interface SshKeyInfo {
  type: string;
  comment: string;
}

/* Assistant bridge (see docs/BRIDGE.md) --------------------------------------- */

/** Areas of the app the bridge can reach. */
export type BridgeScope = 'http' | 'database' | 'ssh' | 'terminal';

/** Saved bridge settings. The bridge starts on; the user can turn it, or each area, off. */
export interface BridgeSettings {
  enabled: boolean;
  /** Areas that are on while the bridge is on. */
  scopes: Record<BridgeScope, boolean>;
}

export interface BridgeStatus extends BridgeSettings {
  /** Whether Nest is listening on its local channel (false if another Nest already is). */
  listening: boolean;
}

/** Answer of the renderer to a bridge command. */
export type BridgeReply = { ok: true; data: unknown } | { ok: false; error: string };

/** Result of saving the Claude extension (`.mcpb`). */
export interface ClaudeExtensionSaved {
  filePath: string;
  /** Claude configuration files from which an older Nest connector entry was removed. */
  cleaned: string[];
}

/** One handled (or refused) bridge command, for the activity list. */
export interface BridgeActivity {
  id: string;
  command: string;
  ok: boolean;
  error?: string;
  /** ISO timestamp. */
  at: string;
  durationMs: number;
}

/* Export / import of .nest files ---------------------------------------------- */

/** What goes into a .nest export: the chosen collections, database connections and SSH servers. */
export interface TransferSelection {
  collectionIds: string[];
  /** Also export the requests that are not in a collection. */
  ungroupedRequests: boolean;
  connectionIds: string[];
  sshServerIds: string[];
}

/** What can be exported (names only), listed in the Export dialog. */
export interface TransferItems {
  collections: { id: string; name: string; requests: number }[];
  /** Requests that are not in a collection. */
  ungroupedRequests: number;
  connections: { id: string; name: string; type: DatabaseType }[];
  sshServers: { id: string; name: string; address: string }[];
}

export interface TransferCount {
  created: number;
  updated: number;
}

/** What importing a .nest file changed. Items with the same id are replaced, others added. */
export interface TransferImportSummary {
  /** When the file was exported (ISO timestamp). */
  exportedAt: string;
  collections: TransferCount;
  requests: TransferCount;
  connections: TransferCount;
  sshServers: TransferCount;
  connectionIds: string[];
  sshServerIds: string[];
}
