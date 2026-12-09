# Assistant extension

The extension lets an AI assistant (such as Claude) or a script work with a **running** Nest. It
reaches only what is listed below. It cannot reach anything else on the computer, and it cannot
reach other Nest data. In the code it is called the *bridge*.

It is **on by default**. Click **Extension** in the top bar to turn it off, or to turn off one
area (HTTP, Database or SSH). The dialog also shows the recent commands. The choice is saved in
`<userData>/bridge-settings.json`.

## What it can do

| Area | Allowed | Not allowed |
| --- | --- | --- |
| **HTTP** | List, read, add, change and delete saved requests and collections, with their real values (tokens included) | — |
| **Database** | Read what the **open tabs** show (table pages, SQL text and results); **add** a new connection | List, read or change saved connections; run SQL; open tabs |
| **SSH** | List saved servers (name, host, port, user); **add** a server; open a terminal on a saved server, reconnect or close it; read its screen, type into it, run a command and read its output | Read servers' passwords or keys; change or delete saved servers |
| **Terminal** | Open consoles of this computer (Command Prompt, PowerShell, the user's shell), as administrator after the user approves it; read, type, run commands; reconnect or close them | Start other programs directly; skip the Windows permission prompt or the sudo password |

Everything goes through the same code as the UI, so changes are saved (encrypted) and shown at
once. A small notice appears for every change. Commands typed into a terminal are visible in it,
and are remembered in the command history like typed ones.

## Channel

Nest listens on a **local channel** of the computer: no network port is opened and nothing is
written to disk.

| System | Channel |
| --- | --- |
| Windows | Named pipe `\\.\pipe\nest-bridge-<hash>` |
| macOS, Linux | Unix socket `<temp folder>/nest-bridge-<hash>.sock`, readable only by the user (mode 600) |

The hash comes from the user name and the app's data folder (the project folder in development),
so each user, and a development and an installed Nest, have their own channel
(`electron/bridge/pipe.ts`). `NEST_PIPE=<path>` overrides it. If another Nest already listens on
the channel, the new one leaves it alone and its extension stays unavailable.

## Protocol

Connect to the channel and send one JSON object per line:

```json
{ "id": "q1", "command": "http.requests.list", "args": { "query": "users" } }
```

Each answer is one line:

```json
{ "id": "q1", "command": "http.requests.list", "ok": true, "data": { "total": 1, "requests": [ ... ] } }
```

or `{ "id": "q1", "ok": false, "error": "..." }`. Several commands can be sent on one connection;
commands are run one at a time, in the order they arrive. Commands are limited to 1 MB.

### CLI

On the computer where Nest runs:

```bash
npm run bridge -- help
npm run bridge -- http.requests.list "{\"query\": \"users\"}"
npm run bridge -- ssh.tabs.run "{\"id\": \"<tab id>\", \"command\": \"df -h\"}"
npm run bridge -- --installed db.tabs.list        # the installed app instead of `npm run dev`
```

The CLI prints the answer's `data`, or `{ "error": ... }` with exit code 1 (2 when Nest is not
running).

## Commands

`help` (also `/help` or `?`; a leading `/` is accepted on every command) lists the commands
allowed right now, with their arguments and examples. `node scripts/bridge.js` with no command
prints the CLI usage, followed by that list when Nest is running.

### HTTP

| Command | Arguments | Result |
| --- | --- | --- |
| `http.collections.list` | — | `{ collections: [{ id, name, requests }], requestsOutsideCollections }` |
| `http.collections.create` | `{ name }` | `{ id, name }` |
| `http.collections.update` | `{ id, name }` | Renames the collection |
| `http.collections.delete` | `{ id }` | Deletes the collection **and its requests** |
| `http.requests.list` | `{ collectionId?, query?, limit? }` | `{ total, requests: [{ id, name, method, url, collectionId, collection }] }`. `collectionId: null` gives the requests outside collections |
| `http.requests.get` | `{ id }` | The whole request (`method`, `url`, `params`, `headers`, `body`, `auth`, `settings`…), plus `open` and `unsavedChanges` |
| `http.requests.create` | `{ name?, collectionId?, method?, url?, params?, headers?, body?, auth?, settings?, open? }` | The new request. `open: true` opens it in a tab |
| `http.requests.update` | `{ id, ...fields }` | The changed request. Only the fields given change |
| `http.requests.delete` | `{ id }` | Deletes the request |

Request fields are the same as in a request read with `http.requests.get`:

- `headers`, `params` and `body.form` take `[{ "key": "...", "value": "...", "enabled": true }]` or
  `{ "Name": "value" }`;
- `body`: `{ "mode": "json" | "text" | "xml" | "form-urlencoded" | "multipart" | "none", "raw": "<text>" }`.
  JSON bodies are sent as text in `raw`;
- `auth`: `{ "type": "none" | "bearer" | "basic", "token", "username", "password" }`;
- `settings`: `{ "timeoutMs": 30000, "followRedirects": true }`.

The URL and the query parameters stay in sync, as in the editor. If you change only `url`, the
parameters are rebuilt from it. If you change only `params`, the URL is rebuilt.

**Secrets.** Requests come back with their real values, tokens and passwords included, so an
assistant can copy a token into a new request. Secrets are encrypted only where Nest stores them on
disk; answers travel over the local channel only.

For compatibility, a field sent as `***` still keeps the saved value, and `***` where nothing is
saved is refused, so `***` is never stored by mistake. If the request is open in a tab with unsaved edits, the tab
keeps those edits and the answer says so.

### Database

| Command | Arguments | Result |
| --- | --- | --- |
| `db.tabs.list` | — | `{ tabs: [{ id, kind: "table" \| "sql", title, active, connection: { name, type }, schema?, table? }] }` |
| `db.tabs.get` | `{ id, maxRows? }` | **Table tab:** `view` (data/structure), `columns`, `rows` (current page, at most `maxRows`, default 200, max 1000), `totalRows`, `offset`, `pageSize`, `orderBy`, `unsavedChanges`. **SQL tab:** `sql`, `running`, `error`, `results: [{ command, columns, rows, rowCount, affectedRows, durationMs, truncated }]` |
| `db.connections.create` | `{ type, name?, host?, port?, user?, password?, database?, ssl?, filePath?, color?, test? }` | `{ id, name, type }`. With `test: true`, the connection is tested first and nothing is saved if the test fails |

`type` is `postgres`, `mysql` or `sqlite`; SQLite needs an absolute `filePath`. The id is always
chosen by Nest: a command with an `id` is refused. No command can list, read or change saved
connections. The open tabs only show a connection's name and engine.

Dates are given as ISO text, big integers as text, and binary values as `{ "binary": true, "bytes": n }`.

### SSH

| Command | Arguments | Result |
| --- | --- | --- |
| `ssh.servers.list` | — | `{ servers: [{ id, name, host, port, username, auth }] }`, never passwords or keys |
| `ssh.servers.create` | `{ host, username, name?, port?, password?, privateKey?, passphrase?, color?, test?, open? }` | `{ id, name, host, port, username, test?, tab? }`. Give a password or a private key (its text). `test: true` logs in once first and saves nothing if that fails; `open: true` also opens a terminal (`tab`, as `ssh.tabs.open` returns) |
| `ssh.tabs.open` | `{ serverId }` | Opens a terminal tab and waits until it connects: `{ id, status, error?, newHostKey? }`. The tab opens in Nest's SSH area, even when another area is shown |
| `ssh.tabs.reconnect` | `{ id }` | Reconnects a closed tab, as pressing Enter in it does; same answer as `ssh.tabs.open` |
| `ssh.tabs.close` | `{ id }` | Closes the tab and ends its session |
| `ssh.tabs.list` | — | `{ tabs: [{ id, active, status, server: { name, host, port, username } }] }` |
| `ssh.tabs.read` | `{ id, lines? }` | `{ text, lineCount, screen: "normal" \| "alternate", status }`: the last `lines` lines (default 100, max 2000) |
| `ssh.tabs.write` | `{ id, text?, keys?, enter? }` | Types `text`, then the `keys`, then Enter if `enter` is true |
| `ssh.tabs.run` | `{ id, command, timeoutMs?, quietMs? }` | `{ output, prompt, timedOut, durationMs }` |

- `keys`: one key or a list, such as `"enter"`, `"tab"`, `"escape"`, `"backspace"`, `"up"`,
  `"down"`, `"left"`, `"right"`, `"home"`, `"end"`, `"pageup"`, `"pagedown"`, `"delete"`, or
  `"ctrl+c"` through `"ctrl+z"`.
- `run` clears what is typed at the prompt (Ctrl+U), types the command and Enter, and then waits.
  It stops when no output has arrived for `quietMs` (default 800 ms), or when it reaches
  `timeoutMs` (default 10 s, max 60 s; `timedOut` is then `true`). `output` is what was printed
  after the command line. `prompt` is the line the terminal ended on.
- `run` only accepts one line, and it is refused while a full-screen program (vim, less, htop) is
  open. Use `write` with `keys` to leave the program first.
- Only connected tabs accept input; `write` and `run` never reconnect a closed tab (use
  `ssh.tabs.reconnect`).
- A server's host key is saved on the first connection, as in the UI; a changed host key stops the
  connection.

### Terminal (this computer)

| Command | Arguments | Result |
| --- | --- | --- |
| `terminal.shells` | — | `{ platform, shells: [{ shell, name, command }], admin }` |
| `terminal.tabs.open` | `{ shell?, admin? }` | Opens a console and waits until it starts: `{ id, shell, admin, status, error? }`. `shell` is `cmd` or `powershell` on Windows (default `cmd`), `shell` on macOS / Linux |
| `terminal.tabs.list` | — | `{ tabs: [{ id, active, status, shell, admin, name }] }` |
| `terminal.tabs.read` / `write` / `run` | as `ssh.tabs.*` | Same as the SSH commands, on console tabs |
| `terminal.tabs.reconnect` | `{ id }` | Starts an ended console again |
| `terminal.tabs.close` | `{ id }` | Ends the console and closes its tab |

- Consoles open in Nest's **Terminal** workspace (top bar), even when another workspace is shown.
- With `admin: true`, Windows shows its permission prompt and the command waits (up to two
  minutes) for the user; if they decline, `status` is `error`. On macOS and Linux the console runs
  `sudo -i`, which asks for the password in the terminal: the user types it.
- Console tabs and SSH tabs are separate: `ssh.tabs.*` never reach a console, and `terminal.tabs.*`
  never reach an SSH session. Each area has its own switch.
- `run` clears the prompt with Escape in Command Prompt and PowerShell (Ctrl+U in Unix shells).

## Claude extension (MCP)

**Save extension…** in the Extension dialog writes `nest.mcpb`, a Claude Desktop extension, to the
place you choose. Open the file, or drag it to Claude → Settings → Extensions, and install it.
This is only needed once: the Extension switches control access at once afterwards. Nest never
edits Claude's files. Saving also removes the `mcpServers.nest` entry that earlier versions wrote
to Claude's configuration.

The file is a ZIP that holds:

- `manifest.json` (manifest version 0.3). It names this Nest's channel in `NEST_PIPE`, and lists
  Windows, macOS and Linux as supported.
- The MCP server (`electron/mcp/server.js`) and the shared rules it uses.

How it works:

- Claude runs the server with the Node.js it ships with.
- The server speaks MCP with Claude (JSON-RPC over stdin/stdout).
- It offers one tool per command (`nest_help`, `nest_ssh_tabs_read`, `nest_http_requests_update`…)
  and passes each call to Nest over the local channel.
- The settings and rules apply unchanged. When Nest is closed or the extension is off, the tools
  say so.

An extension saved by a Nest older than the local channel uses `NEST_BRIDGE` (a folder) and must be
saved and installed again.

## Security notes

- The **Terminal** area gives the assistant a console on this computer, with your rights (or
  administrator rights once you approve the Windows prompt). Turn the area off when you do not
  want that.
- Only programs running on this computer can open the channel. On macOS and Linux the socket is
  restricted to your user. Any program you run can use the extension while it is on: turn it, or
  an area, off when you do not need it.
- Requests are sent with their real values, tokens included. They are encrypted where Nest saves
  them, and are never written to disk by the extension.
- The JSON import inbox only **adds** connections. A file dropped there can never change a saved
  connection, even with the same id or name.
