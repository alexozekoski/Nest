<p align="center">
  <img src="build/icon.svg" width="96" height="96" alt="Nest logo" />
</p>

<h1 align="center">Nest</h1>

<p align="center">
  A desktop <strong>HTTP client</strong>, <strong>database client</strong> and <strong>SSH terminal</strong> (plus local consoles) in one app.<br/>
  Built with Electron, Vue 3 (Vue CLI 5) and TypeScript.
</p>

---

Nest has four workspaces and always starts in **HTTP**. Switch between them with the toggle in
the header, or with <kbd>Ctrl</kbd>+<kbd>1</kbd> (HTTP) / <kbd>Ctrl</kbd>+<kbd>2</kbd> (Database) /
<kbd>Ctrl</kbd>+<kbd>3</kbd> (SSH) and <kbd>Ctrl</kbd>+<kbd>4</kbd> (Terminal).
The start-up workspace is set by `INITIAL_MODE` in `src/composables/useAppMode.ts`.

| Workspace | Inspired by | What it does |
| --- | --- | --- |
| **HTTP** | Postman | Build and save HTTP requests in collections; edit params, headers, body and auth; inspect formatted responses; import Postman collections. |
| **Database** | DBeaver | Connect to SQLite, PostgreSQL and MySQL/MariaDB; browse schemas, tables and views; edit rows; change table structure; run SQL. |
| **SSH** | PuTTY / Termius | Save SSH servers (password or private key) and open terminals to run commands, with a remembered command history. |

Everything Nest saves (connections, requests, SSH servers, keys, command history) is **encrypted**
with the operating system keychain — see [Where data is stored](#where-data-is-stored).

## Features

### Database workspace

- **Connections** for SQLite (file), PostgreSQL and MySQL/MariaDB, with a *Test connection* button,
  optional SSL, a color tag (handy to flag production databases) and an optional **icon**: pick any
  image (PNG, JPEG, WebP, GIF, SVG, ICO, BMP) to show as the connection's thumbnail in the explorer.
- **Explorer tree**: connections → schemas → tables and views, with a filter box and right-click menus.
  Each connection shows its engine (PG / MY / SL badge) and each table its **row count and disk size**
  (exact for SQLite; PostgreSQL and MySQL show the fast estimate from table statistics, marked `≈`).
- **Data grid** with pagination, sorting by column, and inline editing:
  - double-click a cell (or press <kbd>Enter</kbd>/<kbd>F2</kbd>) to edit it;
  - add rows, mark rows for deletion, set cells to `NULL`;
  - pending changes are highlighted and saved **in a single transaction** (<kbd>Ctrl</kbd>+<kbd>S</kbd>).
    If anything fails, nothing is written.
- **Structure editor**: list columns (type, nullability, default, primary key), add, rename and drop columns.
- **Create / drop tables** from the explorer.
- **SQL editor** with syntax highlighting, multi-statement scripts (one result tab per statement)
  and "run selection" (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>).
- **Autocomplete** in the SQL editor: suggestions pop up while you type — keywords and functions
  always, and once connected the database's tables, views and columns. It follows the statement:
  tables after `FROM` / `JOIN` / `INTO` / `UPDATE`, columns of the tables in the query after `SELECT` /
  `WHERE` / `ON` / `SET`, and `alias.` or `table.` lists that table's columns. <kbd>↑</kbd>/<kbd>↓</kbd>
  to choose, <kbd>Enter</kbd> or <kbd>Tab</kbd> to insert, <kbd>Esc</kbd> to close,
  <kbd>Ctrl</kbd>+<kbd>Space</kbd> to show all suggestions (also matches inside names).

### HTTP workspace

- Requests with a **name**, **method** (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `QUERY`, `HEAD`,
  `OPTIONS`), **URL**, **query params** (kept in sync with the URL),
  **headers**, **body** (JSON, text, XML, URL-encoded form, multipart form) and **auth** (Bearer, Basic).
- **Collections** to organise saved requests; rename, duplicate and delete from the sidebar.
- **Formatted responses**: status, time and size; pretty-printed and highlighted JSON/XML/HTML, raw view,
  HTML preview, image preview, and a headers table.
- **Copy as cURL**, request timeout and redirect settings, bulk edit for key/value tables.
- Requests are executed by the main process, so there are **no CORS limits** and every header can be set.
- `QUERY` is the new safe, idempotent method of the IETF draft *The HTTP QUERY Method*: like `GET`,
  but the query travels in the request **body** (choose JSON, text… in the Body tab).

### SSH workspace

- **Servers** with host, port, user and either a **password** or a **private key** — pasted as text or
  loaded from a file (OpenSSH, PEM or PuTTY `.ppk`; encrypted keys with their passphrase). The key is
  validated as you type, and *Test connection* logs in without opening a terminal. Servers also get a
  color and an optional icon.
- **Terminals** (xterm.js) with a real pseudo-terminal on the server, so they behave like a local
  Ubuntu terminal: <kbd>↑</kbd>/<kbd>↓</kbd> and <kbd>Ctrl</kbd>+<kbd>R</kbd> browse the shell history,
  <kbd>Tab</kbd> completes, colors work and full-screen programs (vim, htop, less, nano) run fine.
  Open several terminals per server; each is a tab.
- **Saved commands** per server, in the terminal's side panel (**Saved** tab). Every server starts with
  *Files by size* (`ls -lhS`: sizes in K/M/G, largest first). Add, edit and delete commands, or save
  one from the history. Click to put a command at the prompt; double-click or ▶ runs it. Saved
  commands are stored encrypted.
- **Command history in Nest** (**History** tab): commands run at a shell prompt are remembered per
  server (up to 500, newest first, duplicates merged). Click one to put it at the prompt, double-click
  to run it, search or remove entries. Like bash, a command typed with a **leading space** is not
  remembered, and text the server does not echo (passwords) never is.
- **Host keys** are checked like OpenSSH's `accept-new`: the server's key is saved on the first
  connection, and a later connection with a different key is refused (possible man-in-the-middle)
  until you choose **Forget host key** in the server's menu.
- Copy with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> (or <kbd>Ctrl</kbd>+<kbd>C</kbd> with a selection),
  paste with <kbd>Ctrl</kbd>+<kbd>V</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>; right-click copies
  the selection or pastes. When a session ends, press <kbd>Enter</kbd> to reconnect.
- **Terminal workspace** (<kbd>Ctrl</kbd>+<kbd>4</kbd>, **Terminal** in the top bar): consoles of this
  computer — **Command Prompt** and **PowerShell** on Windows, your shell (zsh, bash…) on macOS and
  Linux — each also **as administrator** (shield icon). They work like the SSH terminals: tabs,
  history, saved commands (*Files by size* is `dir /O-S` in Command Prompt) and copy/paste. As
  administrator, Windows asks for permission first and a small helper runs the console elevated; on
  macOS and Linux it runs `sudo -i`, which asks for your password in the terminal.
- **Open terminals come back**: when Nest starts, the terminal tabs that were open (SSH and local)
  reopen with what their screens showed (last 2000 lines, stored encrypted) and connect again.
  Administrator consoles wait for <kbd>Enter</kbd>, so the Windows prompt never appears unasked.

### Export and import (.nest)

**Export** saves the HTTP collections, database connections and SSH servers you choose to one
encrypted `.nest` file. SSH servers go with their passwords, **private keys**, passphrases, saved
commands and trusted host keys.

- **Export** in the header opens the dialog with everything selected. Untick any section or item:
  a single collection, a single connection or a single server is enough.
- **Export…** in the right-click menu of a collection, connection or server opens it with only that
  item selected.

**Import** in Nest on another computer reads the file back: items with the same id are replaced and
the others are added.

- By default the file is encrypted (AES-256-GCM) with a key built into Nest, so any copy of Nest
  can import it without a password. Nobody can read it without Nest. But anyone who extracts that
  key from the app could decrypt it, so keep the file as safe as the data inside it.
- Optionally, tick **Protect with my own password**. The file then also needs that password
  (stretched with scrypt), and without it the file cannot be opened, even by Nest.
- A wrong password or a changed byte is detected, and nothing is imported. A host key already
  trusted on the importing computer is never replaced.

### Assistant extension

The **Extension** button in the header controls the assistant extension. With it, a script or an AI
assistant (such as Claude) can work with the running app:

- **HTTP**: list, read, add, change and delete requests and collections. Requests come back with
  their real values; secrets are only encrypted on disk.
- **Database**: read what the open tabs show, and add new connections. Saved connections can never
  be read or changed.
- **SSH**: add servers, open terminals on saved servers, read and type into them, or run a command
  and get its output. Server passwords and keys are never shown.
- **Terminal**: open consoles of this computer (Command Prompt, PowerShell, shell), read them and run
  commands. An administrator console only opens after you approve the Windows prompt (or type the
  sudo password).

The extension is on by default. Each area can be turned off, or all of it. Commands travel over a
local channel (a named pipe on Windows, a Unix socket on macOS and Linux): no network port, nothing
written to disk. You can also run `npm run bridge -- help`. See
[docs/BRIDGE.md](docs/BRIDGE.md).

**Save extension…** in the same dialog writes `nest.mcpb`, an extension for the Claude desktop app
on Windows, macOS and Linux. Open the file to install it. Claude can then use these tools directly,
with no shared folder and no network port.

### JSON import

Requests, collections and connections can be created from JSON — handy for scripts or an AI assistant:

- **Import** button in the header (drop or choose a file: Postman collection, Nest JSON or `.nest`);
- **inbox folder**: any `.json` saved in `inbox/` (development) or `%APPDATA%\Nest\inbox` (installed app)
  is imported automatically while Nest is running;
- **terminal**: `npm run import -- my-requests.json`, or `Nest.exe --import my-requests.json`;
- **Postman**: collections exported from Postman (v2.0 / v2.1) are imported directly, with folders,
  bodies, auth and collection variables.

```json
{
  "collections": [
    { "name": "Users API", "requests": [
      { "name": "List users", "url": "https://api.example.com/users", "headers": { "Accept": "application/json" } },
      { "name": "Create user", "method": "POST", "url": "https://api.example.com/users", "json": { "name": "Ada" } }
    ] }
  ],
  "connections": [
    { "name": "Local Postgres", "url": "postgres://postgres:postgres@localhost:5432/app" }
  ]
}
```

Items with the same name are updated instead of duplicated. Inbox files are the exception for
connections: they are always added as new ones, so a file dropped there can never change a saved
connection. The full format is in
[docs/IMPORT_FORMAT.md](docs/IMPORT_FORMAT.md); a ready-to-use file is in
[examples/import-example.json](examples/import-example.json).

## Requirements

- [Node.js](https://nodejs.org/) **22.12 or newer** (22 or 24 LTS) and npm. Electron 45 needs it to
  download its binary; older Node versions fail with `ERR_REQUIRE_ESM`.
- No C++ build tools are needed: SQLite runs through WebAssembly ([sql.js](https://sql.js.org/)) and
  SSH through the pure-JavaScript [ssh2](https://github.com/mscdex/ssh2) package (it tries to build an
  optional native speed-up during `npm install`; if that fails a warning is printed and it is simply not used).
  Local consoles use [@lydell/node-pty](https://www.npmjs.com/package/@lydell/node-pty), which ships
  prebuilt binaries for Windows, macOS and Linux.

## Getting started

```bash
npm install
npm run dev
```

`npm run dev` starts the Vue dev server on `http://127.0.0.1:9080` and opens the Electron window
when it is ready. Run `npm install` again whenever `package.json` changes (for example after an update
that added SSH or local consoles: they need `ssh2`, `@xterm/xterm`, `@xterm/addon-fit` and `@lydell/node-pty`). Renderer changes hot-reload; after changing files in `electron/`, stop and run
`npm run dev` again.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Development mode (Vue dev server + Electron). |
| `npm run build` | Builds the installer for the current OS: `release/` then holds only the installer (e.g. `release/Nest-0.1.0-win-x64.exe`). |
| `npm run build:app` | Only compiles: the renderer into `dist/` and the main process into `dist-electron/`. |
| `npm run clean` | Deletes the build output: `dist/`, `dist-electron/` and `release/`. |
| `npm start` | Runs Electron on the last compile (run `npm run build:app` first). |
| `npm run dist:win` / `dist:mac` / `dist:linux` | Builds the Windows / macOS / Linux installers. |
| `npm run logo -- <option>` | Switches the logo to `honeycomb` (current), `nodes` or `braces` (see `build/logo-options/`). |
| `npm run typecheck` | Type-checks the renderer (`vue-tsc`) and the main process (`tsc`). |
| `npm test` | Runs the automated tests (database, storage, SSH, drivers, HTTP client, JSON/Postman import, bridge, .nest export). |
| `npm run test:e2e` | Runs the UI end-to-end tests in headless Chromium (see *Tests*). |
| `npm run import -- <file.json>` | Queues JSON requests/connections for import (see [docs/IMPORT_FORMAT.md](docs/IMPORT_FORMAT.md)). |
| `npm run bridge -- <command> [json]` | Sends a command to the running app through the bridge (see [docs/BRIDGE.md](docs/BRIDGE.md)). |

## Building installers

Installers are made with [electron-builder](https://www.electron.build/) and land in `release/`:

| OS | Command | Files |
| --- | --- | --- |
| Windows | `npm run build` or `npm run dist:win` | `Nest-<version>-win-x64.exe` (setup wizard: install folder, desktop and Start menu shortcuts) |
| macOS | `npm run build` or `npm run dist:mac` | `Nest-<version>-mac-x64.dmg` (Intel) and `Nest-<version>-mac-arm64.dmg` (Apple Silicon) |
| Ubuntu / Linux | `npm run build` or `npm run dist:linux` | `Nest-<version>-linux-x86_64.AppImage` (any distribution) and `Nest-<version>-linux-amd64.deb` (Ubuntu / Debian) |

Each OS builds its own installer: run the command on that system (`npm run build` picks the current
one). From Windows you can build the Linux packages with Docker (the separate `node_modules` volume
keeps your Windows `node_modules` untouched):

```bash
docker run --rm -v "${PWD}:/project" -v nest_node_modules:/project/node_modules -w /project node:22 \
  bash -c "npm ci && npm run dist:linux"
```

The macOS installer needs a Mac. **Without a Mac, use GitHub Actions**: the workflow in
`ci/github-build-installers.yml` builds all three on GitHub's Windows, macOS and Ubuntu machines. Copy
it to `.github/workflows/build-installers.yml`, push the project to GitHub, then either run it from
**Actions → Build installers → Run workflow**, or push a
version tag (`git tag v0.1.0 && git push --tags`) to also get a draft GitHub Release with the files.
Download the installers from the run's **Artifacts**. Commit `package-lock.json` (the workflow uses `npm ci`).

**Installing**

- **Windows**: run the `.exe`. Without a code-signing certificate, SmartScreen shows "Windows protected
  your PC": click **More info → Run anyway**.
- **macOS**: open the `.dmg` and drag Nest to Applications. Builds without an Apple Developer ID are not
  notarized: the first time, right-click the app → **Open** (or allow it in System Settings → Privacy &
  Security). If macOS says the app "is damaged", run `xattr -cr /Applications/Nest.app`. The GitHub
  workflow signs it ad hoc so it runs on Apple Silicon; locally you can do the same with
  `npm run dist:mac -- -c.mac.identity=-`.
- **Ubuntu**: `sudo apt install ./Nest-<version>-linux-amd64.deb` (adds Nest to the app menu), or
  `chmod +x Nest-*.AppImage && ./Nest-*.AppImage` (on Ubuntu 22.04+ the AppImage needs `libfuse2`).

**Version and signing.** The version comes from `package.json` (`"version"`). To sign: on Windows set
`CSC_LINK` / `CSC_KEY_PASSWORD` to your certificate; on macOS a Developer ID certificate in the keychain
is used automatically (in the workflow, add the `CSC_LINK` and `CSC_KEY_PASSWORD` secrets) — see
electron-builder's [code signing guide](https://www.electron.build/code-signing). Native speed-ups of
the `ssh2` package are not rebuilt for Electron (`"npmRebuild": false`), so no C++ tools are needed;
SSH then uses its JavaScript implementation.

## Tests

```bash
npm test          # main process: SQLite through the real IPC handlers, encrypted storage, SSH sessions
                  # (simulated server), PostgreSQL/MySQL drivers (simulated libraries), HTTP client
                  # against a local server, JSON/Postman import
npm run test:e2e  # UI: drives the built renderer with a simulated backend
```

`npm test` needs nothing extra. The UI tests need Playwright once:
`npm install --no-save playwright && npx playwright install chromium`.

| Suite | File | What it covers |
| --- | --- | --- |
| Backend | `tests/backend.test.js` | Every IPC channel with a real SQLite file: connections, encryption, thumbnails, tables, transactional edits, scripts, structure changes, persistence, SSH servers, errors |
| Storage | `tests/storage.test.js` | Encryption at rest, files from older versions, undecryptable files, migration from the old app name, images, secret redaction, key files |
| SSH | `tests/ssh.test.js` | Sessions against a scripted SSH server: output, resize, host keys, auth and network errors, private keys, history, prompt detection |
| SQL autocomplete | `tests/sql-complete.test.js` | Context (tables / columns / keywords), aliases, schemas, quoting, strings and comments |
| Drivers | `tests/drivers.test.js` | PostgreSQL / MySQL result shapes, multi-statement scripts, transactions, column metadata |
| HTTP | `tests/http.test.js` | gzip, charsets, 204/HEAD, redirects, big bodies, headers, forms, URL encoding, errors |
| Import | `tests/import.test.js` | Nest JSON format, Postman v2.0/v2.1 (requests without URL, duplicate names), validation, inbox folder |
| UI | `tests/e2e/e2e.test.js` | Connections and thumbnails, data grid editing and shortcuts, structure, SQL editor, HTTP editor (QUERY included) and responses, collections, import, SSH servers, terminals and command history |

## Using Nest

### Keyboard shortcuts

| Shortcut | Where | Action |
| --- | --- | --- |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> / <kbd>4</kbd> | Anywhere | Switch to the HTTP / Database / SSH / Terminal workspace |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | SQL editor | Run the script, or only the selected text |
| <kbd>Ctrl</kbd>+<kbd>Space</kbd> | SQL editor | Show suggestions (tables, columns, keywords) |
| <kbd>↑</kbd> / <kbd>↓</kbd>, <kbd>Enter</kbd> / <kbd>Tab</kbd>, <kbd>Esc</kbd> | SQL suggestions | Choose, insert, close |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | HTTP request | Send the request |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | Data grid | Save pending row changes |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | HTTP request | Save the request |
| <kbd>Enter</kbd> / <kbd>F2</kbd> | Data grid | Edit the selected cell |
| <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> | Data grid (editing) | Confirm the cell and move to the next / previous one |
| Arrow keys | Data grid | Move the selected cell |
| <kbd>Delete</kbd> | Data grid | Mark / unmark the selected row for deletion |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> | Data grid | Copy the selected cell |
| <kbd>F5</kbd> | Data grid | Reload the current page |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> / <kbd>Ctrl</kbd>+<kbd>V</kbd> | SSH terminal | Copy the selection / paste |
| <kbd>↑</kbd> / <kbd>↓</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd> | SSH terminal | Browse / search the server's shell history |
| <kbd>Enter</kbd> | SSH terminal (disconnected) | Reconnect |

On macOS use <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd>.

### Editing rows

Edits are applied when you click **Save**. Nest identifies each row by its primary key.
Tables **without a primary key** are matched by all of their column values; if an update or
delete would touch more than one row, the whole save is rolled back and nothing changes.

### Where data is stored

Saved data lives in the Electron *userData* folder (open it from **Help → Open Data Folder**):

| OS | Folder |
| --- | --- |
| Windows | `%APPDATA%\Nest` |
| macOS | `~/Library/Application Support/Nest` |
| Linux | `~/.config/Nest` |

| File | Contents |
| --- | --- |
| `connections.json` | Database connections, passwords included |
| `requests.json` | HTTP collections and requests (tokens, auth settings, headers, bodies) |
| `ssh-servers.json` | SSH servers, passwords, private keys and passphrases |
| `ssh-history.json` | Commands remembered per SSH server |
| `ssh-commands.json` | Commands saved per SSH server |
| `ssh-known-hosts.json` | Host key fingerprints of the SSH servers you connected to |
| `terminal-tabs.json` | Terminal tabs that were open (SSH and local consoles) and the text their screens showed, restored at start |
| `bridge-settings.json` | Whether the assistant bridge and each of its areas are on (not secret, not encrypted) |
| `*.bak` | The previous version of each file, used if a file is ever found damaged |
| `inbox/` | JSON import folder (installed app only) |

**Every file is encrypted as a whole** with the operating system keychain through Electron's
`safeStorage` (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux), so host names, user
names, passwords, tokens and keys are never readable on disk. Consequences:

- the files can only be read by **the same user on the same computer**. Copying them to another
  machine or account does not work: Nest keeps such a file as `*.undecryptable-<time>` and starts
  empty;
- files written by earlier versions (plain JSON) are encrypted automatically on the next start;
- to move your data to another computer, use **Export** / **Import** (`.nest`), see above;
- on Linux without a keychain service, `safeStorage` is unavailable and the files stay plain JSON
  (a warning is logged).

**Saving is crash-safe.** Each file is first written to a temporary file and flushed to the disk
(fsync). Only then is it renamed over the old one, so a crash, a killed process or a power cut
leaves either the old file or the new one, never a mix. If OneDrive or an antivirus briefly locks
the file, the rename is retried for about 2 seconds. If it is still locked, the save fails with a
clear message and the file on disk stays unchanged: it is never written in place. Before each
save, the current version is kept as `<file>.bak`, encrypted too. If a file is ever found damaged
(for example after a disk or sync-tool problem), it is set aside as `*.corrupt-<time>` and the
backup is used. SQLite databases opened in Nest are saved the same way.

Files copied into `inbox/processed/` and `inbox/failed/` have passwords, tokens, API keys and other
secrets replaced with `***`.

**Upgrading from Drove or Conduit** (the app's previous names): on the first start, the saved
connections, requests, SSH servers, command history and known hosts are copied from `%APPDATA%\Drove`
(or, if there is none, `%APPDATA%\Conduit`; on macOS/Linux the equivalent folders) into the Nest
folder, together with the encryption key file (`Local State`) so the encrypted files stay readable.
Nothing that already exists in the Nest folder is replaced, and the old folder is left untouched as a
backup.

## Project structure

```
.
├── build/                  App icons (SVG source, PNG, ICO) used by electron-builder
├── docs/
│   ├── ARCHITECTURE.md     How the processes, IPC, drivers and UI fit together
│   ├── BRIDGE.md           Assistant bridge: protocol, commands and limits
│   └── IMPORT_FORMAT.md    JSON format for importing requests and connections
├── examples/               Sample import file
├── electron/               Main process (Node.js) — compiled by tsc to dist-electron/
│   ├── main.ts             App lifecycle, window, menu
│   ├── preload.ts          Secure bridge exposed to the renderer as window.nest
│   ├── bridge/             Assistant bridge (command files in, answers out)
│   ├── ipc/                IPC handler registration
│   ├── database/           Driver interface, SQL generation, SQLite/PostgreSQL/MySQL drivers
│   ├── http/               HTTP client (Node fetch)
│   ├── import/             JSON import service and inbox folder watcher
│   ├── ssh/                SSH sessions (ssh2) and known host keys
│   ├── storage/            Encrypted, crash-safe JSON persistence (connections, requests, SSH servers, history, saved commands)
│   ├── transfer/           .nest export / import (encrypted)
│   └── types/              Type declarations for the ssh2 package
├── public/index.html       HTML template (CSP in production)
├── scripts/import.js       CLI that queues JSON files into the import inbox
├── scripts/bridge.js       CLI that sends one command through the assistant bridge
├── tests/                  Automated tests (npm test, npm run test:e2e)
├── src/                    Renderer process (Vue 3 + TypeScript) — built by Vue CLI to dist/
│   ├── api/                Typed wrapper around the IPC bridge
│   ├── bridge/             Assistant bridge command handlers and live tab registry
│   ├── assets/             Logo
│   ├── components/
│   │   ├── common/         Reusable UI (modal, tabs, split pane, code editor, icons…)
│   │   ├── database/       Database workspace
│   │   ├── http/           HTTP workspace
│   │   ├── ssh/            SSH workspace (server list and dialog, terminal, saved commands and history panel)
│   │   └── layout/         Header, import, export and bridge dialogs
│   ├── composables/        Shared state (connections, tabs, requests, SSH servers/sessions/history, toasts, dialogs)
│   ├── shared/             Types and IPC contract shared with the main process
│   ├── styles/theme.css    Design tokens and global styles
│   └── utils/              Formatting, highlighting, URL and cURL helpers
├── package.json
├── tsconfig.json           Renderer TypeScript config
├── tsconfig.electron.json  Main process TypeScript config
└── vue.config.js           Vue CLI config
```

## Security

- The renderer runs with `contextIsolation`, `sandbox` and no Node.js integration.
- The only bridge is `window.nest.invoke(channel, ...args)`, limited to known channel prefixes,
  and the main process only accepts calls from the app's own page.
- A strict Content Security Policy is applied to the production build.
- External links open in the default browser; in-app navigation is blocked.
- Saved data is encrypted at rest with the OS keychain (see *Where data is stored*).
- SSH host keys are verified against the saved fingerprint; a changed key aborts the connection.
- The SSH command history is read from the screen at a shell prompt, so input the server does not
  echo (passwords at `sudo` or `ssh` prompts) is never recorded.
- The assistant extension is limited to the areas listed in *Assistant extension*. It cannot read
  or change saved database connections, and never sees SSH server passwords or keys. Each area can
  be turned off.
- `.nest` exports are encrypted with AES-256-GCM. The default key is built into the app, so treat
  the files like the data inside them; use the optional password for stronger protection.

## Known limitations

- **SQLite** is loaded into memory by sql.js and written back to the file after each change.
  Very large files use a matching amount of memory, and changes made by other programs while the
  connection is open will be overwritten. Use the SQL editor for `VACUUM` and similar maintenance.
- PostgreSQL `json` columns (not `jsonb`) cannot be used to match rows of tables without a primary key.
- Binary values (BLOB/bytea) are displayed as `[binary N KB]` and cannot be edited in the grid.
- `GET` and `HEAD` requests are sent without a body, and a few ports on the fetch standard's
  "bad ports" list (for example 6000 and 6665–6669) cannot be called (limitations of `fetch`).
- TLS certificates are always verified for HTTP requests; database SSL does not verify certificates.
- Local consoles: node-pty's binary is the one `npm install` picked for the computer that builds the
  installer, so build each installer on its own OS and architecture (an Apple Silicon `.dmg` built on
  an Intel Mac has no working console). Administrator consoles on Windows need Nest's executable to
  run in Node mode (Electron's *RunAsNode* fuse, on by default).
- SSH: no port forwarding, SFTP, jump hosts or SSH agent. Keyboard-interactive logins are answered
  with the saved password, so one-time codes (2FA prompts) are not supported yet.
- The Nest command history recognizes prompts that end with `$`, `#`, `%`, `>` or `❯`; commands typed
  in other programs that read input line by line are not remembered (the shell's own history still works).

## Troubleshooting

- **Port 9080 is busy**: change `devServer.port` in `vue.config.js` and the two `9080` URLs in the
  `dev:electron` script of `package.json`.
- **Electron download fails during `npm install`** (corporate proxy): set `ELECTRON_MIRROR`, or
  configure npm's `proxy`/`https-proxy`, then reinstall.
- **`ERR_REQUIRE_ESM` … `@electron/get`** or **"Electron failed to install correctly"**: your Node.js is
  older than 22.12. Install Node.js 22 LTS or newer, open a new terminal, check `node -v`, and run
  `npm run dev` again. Electron downloads its binary on the first run.
- **Blank window in production**: run `npm run build:app` before `npm start`.
- **`Can't resolve '@xterm/xterm'`** when starting, or **"SSH support needs the ssh2 package"** when
  connecting: dependencies changed; run `npm install` and start again.

## License

No license has been chosen yet. Add a `LICENSE` file before distributing the app.
