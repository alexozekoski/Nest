# Nest architecture

This document explains how Nest is put together and how to extend it.

## Process model

Nest is a standard Electron app with two processes:

```
┌───────────────────────────────┐        IPC (invoke)        ┌────────────────────────────────┐
│ Renderer process (Chromium)   │ ─────────────────────────▶ │ Main process (Node.js)         │
│ Vue 3 + TypeScript (src/)     │ ◀───────────────────────── │ electron/                      │
│                               │   { ok, data | error }     │                                │
│ • UI components               │                            │ • Database drivers (pg, mysql2,│
│ • Composables (shared state)  │                            │   sql.js)                      │
│ • No Node.js access           │                            │ • HTTP client (fetch)          │
│ • xterm.js terminals          │ ◀── events (nest:event) ── │ • SSH sessions (ssh2)          │
└──────────────▲────────────────┘                            │ • Encrypted JSON storage       │
               │ window.nest                              └────────────────────────────────┘
       ┌───────┴────────┐
       │ preload.ts     │  contextBridge, sandboxed
       └────────────────┘
```

- The **renderer** (`src/`) is a Vue 3 single-page app built by Vue CLI 5. It has no access to
  Node.js; it only sees `window.nest`.
- The **preload script** (`electron/preload.ts`) exposes one function,
  `invoke(channel, ...args)`, and rejects channels outside a known set of prefixes.
- The **main process** (`electron/`) owns everything that touches the outside world: database
  connections, HTTP requests, SSH sessions, files and native dialogs.

Databases, HTTP requests and SSH are deliberately handled in the main process: database and SSH
libraries need Node.js, and running HTTP requests there avoids browser CORS rules.

## Build pipeline

| Part | Tool | Input | Output |
| --- | --- | --- | --- |
| Renderer | Vue CLI 5 (webpack 5, ts-loader) | `src/`, `public/index.html` | `dist/` |
| Main + preload | `tsc -p tsconfig.electron.json` | `electron/`, `src/shared/` | `dist-electron/` |
| Installer | electron-builder | `dist/`, `dist-electron/`, production `node_modules` | `release/` |

In development the window loads `http://127.0.0.1:9080` (Vue dev server, hot reload). In
production it loads `dist/index.html` through `file://`, which is why `vue.config.js` sets
`publicPath: './'`.

The built-in Vue CLI type checker is disabled for speed; run `npm run typecheck`, which uses
`vue-tsc` (full support for `<script setup>`) and `tsc` for the main process.

## IPC contract

All channels are declared once in [`src/shared/ipc.ts`](../src/shared/ipc.ts):

```ts
export interface IpcContract {
  'db:tables': (connectionId: string, schema: string) => TableInfo[];
  // ...
}
```

From that single interface:

- the main process registers handlers with a typed `handle(channel, handler)` helper
  (`electron/ipc/registerIpcHandlers.ts`); arguments and return types are checked by TypeScript;
- the renderer calls `invoke(channel, ...args)` (`src/api/bridge.ts`), and `src/api/index.ts`
  groups the calls into a readable facade (`api.db.tables(id, schema)`).

Handlers never throw across the bridge. Every reply is an envelope:

```ts
type IpcResponse<T> = { ok: true; data: T } | { ok: false; error: string };
```

`invoke` unwraps it and re-throws a normal `Error` with the original message, so components can
use `try/catch` and show the message in a toast.

Arguments are deep-copied to plain objects before crossing the bridge (`toPlain`), because Vue
reactive proxies cannot be cloned by Electron.

### Adding a channel

1. Add the signature to `IpcContract` in `src/shared/ipc.ts` (prefix it with an existing group, or
   add the new prefix to `ALLOWED_PREFIXES` in `electron/preload.ts`).
2. Register the handler in `electron/ipc/registerIpcHandlers.ts` with `handle(...)`.
3. Add a method to `src/api/index.ts`.

## Database layer

```
DatabaseDriver (interface)
└── BaseSqlDriver (abstract) — SQL generation shared by all engines
    ├── SqliteDriver   — sql.js (WebAssembly)
    ├── PostgresDriver — pg
    └── MysqlDriver    — mysql2
```

`ConnectionManager` keeps one live driver per saved connection and creates drivers through
`createDriver(config)`.

### What the base class does

`BaseSqlDriver` (`electron/database/DatabaseDriver.ts`) implements the generic operations using
two dialect hooks, `quoteIdentifier()` and `placeholder()`:

- `getRows()` — `SELECT <columns> FROM <table> [ORDER BY] LIMIT/OFFSET` plus a `COUNT(*)`;
- `applyChanges()` — deletes, updates and inserts inside **one transaction**;
- `createTable()`, `dropTable()`, `addColumn()`, `renameColumn()`, `dropColumn()`.

Identifiers are always quoted and values are always bound parameters. Column types and default
values in the structure editor are raw SQL by design (they are expressions), but `;` is rejected
to prevent accidental extra statements.

### Row identity and safety

The data grid identifies a row by its primary key. Without a primary key it sends every original
column value. In `applyChanges()` each `UPDATE`/`DELETE` must affect **exactly one row**; otherwise
the transaction is rolled back and the error is shown, so duplicate rows are never changed by
accident.

### Engine specifics

| | SQLite | PostgreSQL | MySQL / MariaDB |
| --- | --- | --- | --- |
| Library | sql.js (wasm) | pg | mysql2 |
| Placeholders | `?` | `$1, $2…` | `?` |
| Identifier quote | `"name"` | `"name"` | `` `name` `` |
| "Schemas" | `main` (shown flat) | namespaces | databases |
| Dates | as stored | kept as strings (type parsers) | `dateStrings: true` |
| Big numbers | — | strings (default) | `bigNumberStrings: true` |
| Multi-statement scripts | `iterateStatements` | simple query protocol | `multipleStatements: true` |

The SQL editor runs on a **dedicated session** connection for PostgreSQL and MySQL, so session
state (`SET`, `USE`, `BEGIN` … `COMMIT` across runs, temporary tables) behaves as expected.

**Table statistics** (row count and size shown in the explorer) come from `listTables()`: PostgreSQL
uses `pg_class.reltuples` and `pg_total_relation_size()`, MySQL uses `information_schema.TABLES`,
and SQLite counts rows exactly and measures each table and its indexes by walking the b-tree pages
of the database file (`drivers/sqliteFile.ts`, needed because the sql.js build has no `dbstat`).

**SQLite persistence**: sql.js holds the database in memory. `SqliteDriver` loads the file on
connect and writes it back atomically (temporary file + rename) after any statement that may
have modified it, or after a transaction completes.

### Adding a database engine

1. Add the engine to `DatabaseType` in `src/shared/types.ts`.
2. Create `electron/database/drivers/<Engine>Driver.ts` extending `BaseSqlDriver` and implement:
   `connect`, `disconnect`, `listSchemas`, `listTables`, `listColumns`, `executeScript`, `run`,
   `transaction`, `quoteIdentifier`, `placeholder` (override `insertDefaultsSql` if needed).
3. Return it from `createDriver()` in `electron/database/ConnectionManager.ts`.
4. Add display metadata (label, default port, color, type suggestions) in
   `src/components/database/engines.ts`.
5. Add the driver package to `dependencies` in `package.json` so electron-builder packages it.

## HTTP layer

`electron/http/HttpClient.ts` uses Node's built-in `fetch` (undici):

1. normalises the URL (adds `http://` when missing) and validates the protocol;
2. builds headers from enabled rows and adds `Authorization` from the auth settings unless a
   header was set manually;
3. builds the body (`json`/`text`/`xml` as text, `URLSearchParams`, or `FormData`) and sets a
   default `Content-Type`;
4. measures time, reads the whole body and returns it as UTF-8 text or base64 for binary types.

Each request has an `executionId`, so `http:cancel` can abort it with an `AbortController`. The
timeout uses the same mechanism.

## JSON import

`electron/import/ImportService.ts` turns JSON into connections, collections and requests
(format: [IMPORT_FORMAT.md](IMPORT_FORMAT.md)). Postman collection exports are first converted to
the same format by `electron/import/postman.ts`, so they share validation and upsert rules. It works in two phases: first it parses, validates
and merges everything in memory, collecting every problem with its location; only if there are no
problems does it write `connections.json` and `requests.json`. Items are matched by `id` or by name,
so re-importing updates instead of duplicating.

Entry points:

| Entry point | Code |
| --- | --- |
| Import dialog (paste / file) | `import:json`, `import:file` IPC channels |
| Inbox folder | `InboxWatcher` watches the folder (`fs.watch`), imports each `.json`, then moves it to `processed/` (secrets redacted) or `failed/` (+ `.error.txt`). Inbox imports use `addConnectionsOnly`: saved connections are never looked up, so a file can only add connections, never change one |
| `--import <file>` argument | `importFromArgs()` in `main.ts`, also on `second-instance` |
| `npm run import` | `scripts/import.js` validates the JSON syntax and writes it atomically into the inbox |

Before an inbox file is archived, `redactSecrets()` replaces passwords, tokens, API keys, private
keys, secret headers / query parameters / variables, Postman auth values and URL credentials with
`***` (in both `processed/` and `failed/`).

When an import happens outside the UI, the main process pushes an `import-applied` (or
`import-failed`) event on the `nest:event` channel. Events are queued until the page has
loaded. The renderer (`useImports`) reloads connections and requests and shows a toast.

## Export / import (.nest)

`electron/transfer/TransferService.ts` builds the content of an export from the repositories:
requests and collections, connections, and SSH servers with their saved commands and trusted host
keys. `nestArchive.ts` encrypts it:

- gzip, then AES-256-GCM with a random IV; the header (format, protection, key id, salt, IV) is
  authenticated as additional data;
- the key comes from HKDF-SHA256 over the app's built-in secret (`APP_KEYS[1]`, which must never
  change). With the optional password, the scrypt-stretched password (N = 2^15, r = 8) is added to
  the HKDF input;
- reading refuses unknown versions, damaged headers and scrypt costs above 256 MB.

Import checks the whole file before writing anything (phase 1), then writes each repository once
(phase 2). Items with the same id are replaced and the others are added. Host keys are only added
when none is saved for that host and port.

## Assistant extension (bridge)

The bridge (see [BRIDGE.md](BRIDGE.md)) has two halves:

- `electron/bridge/BridgeService.ts` (main process) listens on a local channel: a named pipe on
  Windows, a Unix socket (mode 600) on macOS and Linux; the path comes from `electron/bridge/pipe.ts`.
  Messages are one JSON object per line. For each command, it:
  - checks the command against the settings (on/off and areas, `src/shared/bridge.ts`);
  - sends a `bridge-request` event to the renderer and waits for `bridge:reply` (20 s; for
    `ssh.tabs.run`, its own timeout + 5 s);
  - writes the answer line back on the same connection.

  Commands are processed one at a time. Nothing is written to disk, and no network port is opened.
- `electron/mcp/server.ts` is the Claude extension: an MCP server over stdio that Claude starts,
  passing each tool call to Nest over the channel (`NEST_PIPE`).
- `src/bridge/handlers.ts` (renderer) runs each command through the same composables as the UI
  (`useRequests`, `useConnections`, `useDatabaseTabs`, `useSshSessions`). Open tabs register live
  views in `src/bridge/registry.ts`: `TableTab` and `SqlEditorTab` register what they show, and
  `SshTerminalTab` registers read / type / run access to its xterm buffer.

`src/shared/bridge.ts` (compiled for both processes) holds the command list with the area of each
command. It also holds `applyRequestPatch` (URL and params stay in sync; `***` keeps a saved
value), `maskRequest` for a redacted copy,
terminal key names and the conversion of database values to JSON.

## SSH layer

`electron/ssh/SshManager.ts` drives interactive sessions with the [ssh2](https://github.com/mscdex/ssh2)
package (loaded lazily, so the rest of the app works if it is missing; its types are declared in
`electron/types/ssh2.d.ts`).

```
renderer                                   main
SshTerminalTab ── ssh:connect(serverId, sessionId, size) ──▶ SshManager.open()  (host key + auth)
  xterm.js     ── ssh:write / ssh:resize ─────────────────▶   shell (pty: xterm-256color)
               ◀── ssh-data { sessionId, data } ──────────   stdout + stderr, UTF-8, batched per tick
               ◀── ssh-closed { sessionId, reason? } ─────   end of session
```

- The **renderer chooses the session id**, so output that arrives before `ssh:connect` resolves
  (login banner, first prompt) is routed correctly. A tab keeps its id across reconnects; each
  connection gets a new session id (`useSshSessions`).
- **Host keys** (`KnownHosts`, `ssh-known-hosts.json`) follow OpenSSH's `accept-new`: unknown hosts
  are saved on the first successful login, a different key fails the `hostVerifier` and the
  connection is refused with both fingerprints (`SHA256:…`, OpenSSH format).
- **Auth**: password (also answers keyboard-interactive prompts) or private key + passphrase. Keys
  are checked with `ssh2.utils.parseKey` before connecting (`ssh:checkKey`), with readable errors
  for public keys, missing / wrong passphrases and unknown formats.
- Errors are translated by `describeError()` (authentication, DNS, refused, timeout, unreachable, reset).
- **Latency**: the socket runs with `TCP_NODELAY` (`client.setNoDelay(true)`), like OpenSSH for
  interactive sessions — ssh2 leaves Nagle's algorithm on, which can hold back keystroke packets
  (arrows, typing) for tens of milliseconds. Nothing slow runs in the main process per keystroke:
  the command history is kept in memory and written to disk 1.5 s after the last change (and on quit).
- When the page reloads, every SSH session is closed (`did-start-loading`).

**Command history.** `SshTerminalTab` remembers commands without keylogging: when the user starts
typing it records the text before the cursor (the prompt); on the first line feed after
<kbd>Enter</kbd> it reads that screen line back and `commandFromLine()` (`src/shared/shellHistory.ts`)
keeps what follows the prompt — only if the prompt ends like a shell prompt, the command does not
start with a space and the terminal is not on the alternate screen. History entries are stored by
`SshHistoryRepository` (`ssh-history.json`, 500 per server, duplicates merged). Inserting an entry
sends <kbd>Ctrl</kbd>+<kbd>E</kbd>, <kbd>Ctrl</kbd>+<kbd>U</kbd> and the text (readline: replace the line).

**Local consoles** (the Terminal workspace: `SshWorkspace` with `local`, so each workspace shows
only its own tabs and keeps its own selected tab). Terminal tabs whose server id starts with `local:` (`local:cmd`,
`local:powershell:admin`, `local:shell`…; `src/shared/localTerminal.ts`) are consoles of this
computer. `ssh:connect` / `write` / `resize` / `disconnect` route them to
`electron/terminal/LocalTerminalManager.ts`, which runs the shell in a pseudo-terminal
([@lydell/node-pty](https://www.npmjs.com/package/@lydell/node-pty): ConPTY on Windows) and emits the
same `ssh-data` / `ssh-closed` events, so `SshTerminalTab`, the history and saved commands work
unchanged. In the renderer, `useSshServers().getServer()` returns a stand-in server for these ids.

Administrator consoles on Windows (`electron/terminal/elevated.ts`): Nest listens on a random named
pipe, starts `elevatedHost.js` with its own executable in Node mode through
`Start-Process -Verb RunAs` (the UAC prompt), and the helper connects back with a one-time token,
runs Command Prompt or PowerShell in a pseudo-terminal and relays it as JSON lines. On macOS and
Linux the administrator console is `sudo -i` in a normal pseudo-terminal.

**Saved tabs.** `useSshSessions` saves the open tabs and the last 2000 lines of each screen
(through the registry's terminal readers) two seconds after a change, via `terminal:saveTabs`;
`TerminalTabsRepository` keeps them in memory and writes `terminal-tabs.json` (encrypted) shortly
after, and on quit. At start `SshWorkspace` restores them: each tab prints its saved text, then
connects again, except administrator consoles, which wait for Enter.

## SQL autocompletion

`src/shared/sqlComplete.ts` is a pure function: from the editor text, the caret and a description
of the database (`SqlSchemaInfo`: tables, views, columns), it returns the word range to replace and
ranked suggestions. Context comes from the last keyword of the current statement (tables after
`FROM`/`JOIN`/`INTO`/`UPDATE`, columns after `SELECT`/`WHERE`/`ON`/`SET`/`BY`…), aliases from the
`FROM`/`JOIN` clauses, and nothing is suggested inside strings or comments. While typing only prefix
matches are offered and a complete word closes the list, so <kbd>Enter</kbd> stays predictable;
<kbd>Ctrl</kbd>+<kbd>Space</kbd> also matches word parts and substrings.

`useSqlCompletion` feeds it: table lists come from the explorer's cache (loading missing schemas,
default schema first), columns are fetched with `db:columns` the first time a table appears in a
statement, and both are refreshed after DDL. `CodeEditor` only knows a generic `completer` prop and
draws the popup (teleported to `<body>`, positioned at the caret).

## Renderer

### State

Global state lives in small composables under `src/composables/`. Each module keeps its state at
module level, so every component calling the composable shares the same data — no store library
is needed.

| Composable | Holds |
| --- | --- |
| `useAppMode` | Active workspace (`http` / `database` / `ssh`); the app always starts in `INITIAL_MODE` (`http`) |
| `useConnections` | Saved connections, session status, cached schemas and tables |
| `useDatabaseTabs` | Open table and SQL editor tabs |
| `useRequests` | Collections, saved requests, open request tabs (drafts + responses) |
| `useDialogs` | Promise-based `confirm()` / `prompt()` rendered by `DialogHost` |
| `useToasts` | Notifications rendered by `ToastHost` |
| `useImports` | Runs JSON and `.nest` imports from the UI and applies imports announced by the main process |
| `useBridge` | Assistant bridge status, recent activity, and running the commands sent by the main process |
| `useSshServers` | Saved SSH servers |
| `useSshSessions` | Terminal tabs, their status, and routing of `ssh-data` / `ssh-closed` events |
| `useSshHistory` | Remembered commands per server |
| `useSshCommands` | Saved commands per server (defaults to *Files by size*) |
| `usePersistentRef` | Helper for UI preferences stored in `localStorage` |

### Components

```
App.vue
├── AppHeader              brand, workspace switch, Import and About dialogs
├── DatabaseWorkspace
│   ├── ConnectionTree     explorer + context menus
│   ├── TabBar
│   ├── TableTab
│   │   ├── DataGrid       paging, sorting, editing, transactional save
│   │   └── StructureView  columns: add / rename / drop
│   ├── SqlEditorTab       CodeEditor + ResultGrid
│   ├── ConnectionDialog
│   └── CreateTableDialog
├── HttpWorkspace
│   ├── RequestSidebar     collections + context menus
│   ├── TabBar
│   └── RequestEditor
│       ├── KeyValueEditor params, headers, form fields (ghost row, bulk edit)
│       ├── BodyEditor
│       ├── AuthEditor
│       └── ResponseViewer CodeViewer, headers, previews
├── SshWorkspace
│   ├── SshServerList      servers + context menus
│   ├── TabBar
│   ├── SshTerminalTab     xterm.js terminal, toolbar, history capture
│   │   └── SshHistoryPanel
│   └── SshServerDialog    password or private key (text / file), test connection
├── DialogHost
└── ToastHost
```

All workspaces stay mounted (`v-show`), so switching modes keeps open tabs, unsaved edits,
responses and SSH sessions.

`ThumbnailPicker` (connection and server icons) asks the main process for an image file
(`dialog:openImage`), shrinks it to a 64 × 64 PNG in a canvas (`src/utils/image.ts`), and the main
process only stores small raster data URLs (`sanitizeThumbnail`).

`CodeEditor` is a lightweight editor: a transparent `<textarea>` on top of a highlighted `<pre>`.
The highlighters in `src/utils/highlight.ts` escape all text, so their output is safe for `v-html`.

### Request drafts

An open request tab edits a **draft** (a deep copy of the saved request). The tab shows an
"unsaved" dot whenever the draft differs from the saved version; **Save** copies the draft back
and writes `requests.json`.

The URL bar and the Params table stay in sync: typing in the URL rebuilds the enabled params,
editing params rewrites the query string. Disabled params are kept but left out of the URL.

## Persistence formats

Every data file goes through `JsonFileStore` (`electron/storage/`):

- **Encrypted at rest.** With a `StoreCipher` whose keychain is available (Electron `safeStorage`:
  DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux), the whole JSON document is
  encrypted and the file only contains an envelope:

  ```json
  { "format": "nest-encrypted", "version": 1, "data": "<base64 ciphertext>" }
  ```

  Without a keychain the document is written as plain JSON.
- **Older files** (plain JSON, or `connections.json` with a field-encrypted `password` and
  `"passwordEncrypted": true`) are still read, and `encryptAtRest()` rewrites them encrypted at
  start-up.
- **Crash-safe writes** (`atomicWrite.ts`): the content is written to `<file>.tmp` and flushed
  (fsync), then renamed over the file (retried while Windows reports the file locked by another
  program; if it stays locked the save fails and the file is unchanged, never written in place).
  SQLite databases use the same function.
- **Last good version**: before each write the current file is copied to `<file>.bak` (only if
  it is valid JSON, and only if it is already encrypted when a keychain is available). A damaged
  file is set aside and replaced by its backup.
- **Unreadable files** are copied to `*.corrupt-<time>` (not JSON) or `*.undecryptable-<time>`
  (encrypted by another user or machine) and replaced by defaults, so the app always starts.
- **Old app names**: before the app is ready, `migrateLegacyData()` copies the data files from the
  newest previous data folder (`Drove`, then `Conduit`) when the Nest folder does not have them,
  together with Chromium's `Local State` (it holds the `safeStorage` key; copying it is only
  possible before Chromium creates the new folder's own). Files marked `drove-encrypted` are still
  read and are rewritten as `nest-encrypted` on the next save.

The decrypted documents look like this.

`connections.json`

```json
{
  "version": 1,
  "connections": [
    {
      "id": "…",
      "name": "Local Postgres",
      "type": "postgres",
      "host": "localhost",
      "port": 5432,
      "user": "postgres",
      "password": "postgres",
      "database": "postgres",
      "ssl": false,
      "color": "#3b82f6",
      "logo": "data:image/png;base64,… (optional thumbnail)",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  ]
}
```

`requests.json`

```json
{
  "version": 1,
  "collections": [{ "id": "…", "name": "My API", "createdAt": "…" }],
  "requests": [
    {
      "id": "…",
      "name": "List users",
      "collectionId": "…",
      "method": "GET",
      "url": "https://api.example.com/users?page=1",
      "params": [{ "id": "…", "key": "page", "value": "1", "enabled": true }],
      "headers": [],
      "body": { "mode": "none", "raw": "", "form": [] },
      "auth": { "type": "none", "token": "", "username": "", "password": "" },
      "settings": { "timeoutMs": 30000, "followRedirects": true },
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

`ssh-servers.json`

```json
{
  "version": 1,
  "servers": [
    {
      "id": "…",
      "name": "Web prod",
      "host": "web.example.com",
      "port": 22,
      "username": "deploy",
      "auth": "key",
      "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n…",
      "privateKeyFile": "C:\\Users\\me\\.ssh\\id_ed25519",
      "passphrase": "…",
      "color": "#a78bfa",
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

`ssh-history.json`: `{ "version": 1, "history": { "<server id>": ["uptime", "df -h"] } }` (oldest first).

`ssh-known-hosts.json`: `{ "version": 1, "hosts": { "web.example.com:22": { "fingerprint": "SHA256:…", "keyType": "ssh-ed25519", "addedAt": "…" } } }`.
