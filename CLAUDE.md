# Nest — notes for AI assistants

Nest is an Electron + Vue 3 + TypeScript desktop app with three workspaces: HTTP client, database
client (SQLite / PostgreSQL / MySQL) and SSH terminal. Code, comments and docs are in English.
Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Working with the running app: the bridge

When the user asks about **their** requests, open database tabs or SSH terminals ("can you see my
requests?", "organize my collections", "what does the open table show?", "run df -h on the
server"), use the **assistant extension** (the "bridge" in code). It talks to the app while it
runs, over a local channel (named pipe / Unix socket; no port, no files). The data files on disk
are encrypted, so do not try to read them directly. Full reference: [docs/BRIDGE.md](docs/BRIDGE.md).

**Preferred:** the Claude extension's `nest_*` tools (`nest_help` first). They exist when the user
installed `nest.mcpb` (Extension dialog → Save extension…) and Nest is running. A tool error saying
Nest is not running means: ask the user to start it with `npm run dev`.

**Or send a command** from the project folder, on the computer where Nest runs (a Linux VM that
only mounts the folder cannot reach the channel):

```bash
node scripts/bridge.js help
node scripts/bridge.js http.requests.list '{"query": "users"}'
node scripts/bridge.js http.requests.get '{"id": "<id>"}'
node scripts/bridge.js ssh.tabs.run '{"id": "<tab id>", "command": "df -h"}'
```

It prints the answer's `data` (exit 0), `{ "error": ... }` (exit 1), or exits 2 when Nest is not
running.

**What it allows:**

- **HTTP**: `http.collections.list|create|update|delete` and `http.requests.list|get|create|update|delete`.
  Requests come back with their real values, tokens included (secrets are encrypted only on disk).
  To change a request send only the fields to change, or the object as read.
- **Database**: `db.tabs.list`, `db.tabs.get` (what open tabs show) and `db.connections.create`.
  Saved connections can **never** be listed, read or changed. This is intentional; do not try to
  work around it.
- **SSH**: `ssh.servers.list` (no passwords or keys) and `ssh.servers.create`; `ssh.tabs.open`
  (on a saved server), `ssh.tabs.reconnect`, `ssh.tabs.close`; `ssh.tabs.list|read|write|run`. Saved servers'
  passwords and keys are never shown, and saved servers cannot be changed.
- **Terminal** (this computer): `terminal.shells`, `terminal.tabs.open { shell?, admin? }` (cmd or
  powershell on Windows; admin needs the user's approval in the Windows prompt),
  `terminal.tabs.list|read|write|run|reconnect|close`. Ask the user before running anything
  destructive, and before opening an administrator console.

**Etiquette:**

- Ask before deleting requests or collections.
- Before a bulk change, keep the previous names, collections and URLs, so it can be undone.
- Every change shows a notice in the app, and SSH input is visible in the terminal.

## Development

- `npm run dev`: Vue dev server + Electron. Renderer changes hot-reload; changes in `electron/`
  (and to the bridge command list in `src/shared/bridge.ts`) need a restart.
- `npm run typecheck`, `npm test` (node tests), `npm run test:e2e` (Playwright, needs `dist/`).
- Every data file is encrypted (`safeStorage`) and written crash-safely (`electron/storage/atomicWrite.ts`).
  Keep it that way for new files.
