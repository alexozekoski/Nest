# Importing requests and connections (JSON)

Nest can import HTTP requests, request collections and database connections described in
JSON. This makes it easy to create them from scripts, from other tools, or with the help of an
AI assistant. **Postman collections** can be imported as they are (see
[Postman collections](#postman-collections)).

## Ways to import

| Way | How | When it is imported |
| --- | --- | --- |
| **Import dialog** | Click **Import** in the header, paste JSON or choose a file. | Immediately |
| **Inbox folder** | Save a `.json` file in the inbox folder (see below). | Within a second while Nest is open, otherwise on the next start |
| **CLI (development)** | `npm run import -- my-requests.json` | Same as the inbox (the CLI writes into it) |
| **Installed app** | `Nest.exe --import my-requests.json` | Immediately (also works while Nest is already open) |

### Inbox folder

| Situation | Folder |
| --- | --- |
| `NEST_INBOX` environment variable set | That folder |
| Development (`npm run dev`) | `<project>/inbox` |
| Installed app | `<userData>/inbox` — e.g. `%APPDATA%\Nest\inbox` on Windows |

You can open it from the Import dialog or from **Help → Open Import Inbox**.

After processing, each file is moved:

- `inbox/processed/` — imported successfully;
- `inbox/failed/` — rejected, with a `.error.txt` file explaining every problem.

In both copies, passwords, tokens, API keys, secret headers / query parameters / variables, Postman
auth values and credentials inside URLs are replaced by `***`.

Write files atomically when possible: create `name.json.tmp`, then rename it to `name.json`.

**Connections in inbox files are always added as new connections.** Any program can write to the
inbox, so a saved connection is never changed from there, even with the same `id` or name. To
change a saved connection, edit it in Nest, or use the Import dialog. Requests and collections
are updated by id or name as usual.

### CLI

```bash
npm run import -- examples/import-example.json        # one or more files
type my-requests.json | npm run import                # Windows: from standard input
cat my-requests.json | npm run import                 # macOS / Linux
npm run import -- --installed my-requests.json        # inbox of the installed app
npm run import -- --inbox D:\other\inbox my.json      # a custom inbox
```

## Rules

- **All or nothing.** Everything is validated first; if any item is invalid nothing is imported
  and every problem is reported with its location (e.g. `collections[0].requests[2].url is required`).
- **Update instead of duplicate.** An item with the same `id` — or the same name (case-insensitive) —
  replaces the existing one. Requests are matched by name *within the same collection*. Fields you
  leave out keep their current value, so re-importing a file is safe.
- **Secrets.** Imported data is saved like data typed in the app: in files encrypted with the
  operating system keychain (passwords, tokens and auth settings included).

## Document shape

The top level can be:

1. a document with any of the three lists:

   ```json
   { "connections": [ ... ], "collections": [ ... ], "requests": [ ... ] }
   ```

2. a single request, collection or connection object;
3. an array mixing requests, collections and connections.

Nest recognises each object by its fields: a database `type` (or a database URL) means a
**connection**, a `requests` list means a **collection**, and a `url`/`method` means a **request**.
Partial updates are recognised too: `{ "name": "List users", "headers": { ... } }` is a request
(`params`, `headers`, `body`, `json`, `auth`, `settings`, `collection`) and
`{ "name": "Local Postgres", "password": "new" }` is a connection (`host`, `port`, `database`,
`user`, `password`, `ssl`, `filePath`).

## Requests

```json
{
  "name": "Create user",
  "method": "POST",
  "url": "https://api.example.com/users?notify=true",
  "params": { "source": "nest" },
  "headers": { "Accept": "application/json", "X-Trace": "abc" },
  "json": { "name": "Ada", "admin": false },
  "auth": { "bearer": "eyJhbGciOi..." },
  "settings": { "timeoutMs": 10000, "followRedirects": true },
  "collection": "Users API"
}
```

| Field | Required | Description |
| --- | --- | --- |
| `url` | yes | Full URL. A query string is kept and shown in the Params tab. |
| `name` | no | Defaults to `METHOD host/path`. Used to update an existing request. |
| `method` | no | `GET` (default), `POST`, `PUT`, `PATCH`, `DELETE`, `QUERY`, `HEAD`, `OPTIONS`. |
| `params` | no | Extra query parameters (added to the URL; same key overrides). |
| `headers` | no | Request headers. |
| `body` / `json` | no | See *Bodies* below. `json` is a shortcut for `"body": { "json": ... }`. |
| `auth` | no | See *Auth* below. |
| `settings` | no | `timeoutMs` (0 = no timeout) and `followRedirects`. |
| `collection` | no | Collection name for requests in the top-level `requests` list. Created if missing. |
| `id` | no | Stable id, if you want to target a request regardless of its name. |

### Key/value lists (`params`, `headers`, form fields)

Any of these forms is accepted:

```json
{ "Accept": "application/json", "X-Api-Key": "123" }
[{ "key": "Accept", "value": "application/json" }, { "key": "X-Debug", "value": "1", "enabled": false }]
[["Accept", "application/json"], ["X-Api-Key", "123"]]
```

### Bodies

| JSON | Sent as |
| --- | --- |
| `"body": { "json": { "a": 1 } }` or `"json": { "a": 1 }` | JSON (`application/json`) |
| `"body": { "a": 1 }` (an object without the keys below) | JSON |
| `"body": "{\"a\": 1}"` (a string containing JSON) | JSON |
| `"body": "plain text"` or `{ "text": "..." }` | Text |
| `"body": { "xml": "<a>1</a>" }` | XML |
| `"body": { "form": { "user": "ada" } }` | `application/x-www-form-urlencoded` |
| `"body": { "multipart": { "field": "value" } }` | `multipart/form-data` (text fields) |
| `"body": { "mode": "json", "raw": "...", "form": [] }` | Nest's native format |
| `"body": null` | No body |

`GET` and `HEAD` requests are always sent without a body.

### Auth

```json
"auth": { "bearer": "token" }
"auth": { "basic": { "username": "ada", "password": "secret" } }
"auth": { "type": "bearer", "token": "token" }
"auth": { "type": "basic", "username": "ada", "password": "secret" }
"auth": "token"
"auth": null
```

## Collections

```json
{
  "name": "Users API",
  "requests": [
    { "name": "List users", "url": "https://api.example.com/users" },
    { "name": "Delete user", "method": "DELETE", "url": "https://api.example.com/users/42" }
  ]
}
```

A collection with an existing name receives the requests (new ones are added, same names are updated).

## Connections

```json
{ "name": "Local Postgres", "type": "postgres", "host": "localhost", "port": 5432,
  "user": "postgres", "password": "postgres", "database": "app", "ssl": false, "color": "#3b82f6" }

{ "name": "Shop", "url": "mysql://root:secret@localhost:3306/shop" }

{ "name": "Cloud DB", "url": "postgresql://app:pw@db.example.com:5432/app?sslmode=require" }

{ "name": "App data", "type": "sqlite", "filePath": "C:\\data\\app.db" }
```

| Field | Description |
| --- | --- |
| `type` | `postgres` (`postgresql`, `pg`), `mysql` (`mariadb`) or `sqlite`. Required for new connections unless `url` is given. |
| `url` | Optional connection string: `postgres://`, `postgresql://`, `mysql://`, `mariadb://`, `sqlite:///C:/path/app.db`. |
| `name` | Defaults to `host/database` or the SQLite file name. Used to update an existing connection (not from the inbox). |
| `host`, `port`, `user` (`username`), `password`, `database` (`db`), `ssl` | Network engines. Port defaults to 5432 / 3306. |
| `filePath` (`file`, `path`) | SQLite file. Relative paths are resolved from the folder of a file chosen in the dialog or passed with `--import`; pasted JSON and inbox files need an absolute path. |
| `color` | Hex color tag shown in the explorer. |
| `id` | Stable id, if you want to target a connection regardless of its name (ignored in inbox files). |

## Postman collections

Export the collection from Postman (**⋯ → Export → Collection v2.1**, v2.0 also works) and import
the file with any of the ways above — the Import dialog, the inbox folder or the CLI.

| Postman | Nest |
| --- | --- |
| Collection | Collection with the same name (re-importing updates it) |
| Folders (any depth) | Name prefix: `Users / Admin / Delete user` |
| Method, URL, query params (also disabled ones), headers | Same |
| Path variables (`/users/:id`) | Replaced by their values |
| Body *raw* (JSON / XML / text / HTML) | JSON / XML / text body |
| Body *x-www-form-urlencoded* | Form URL-encoded |
| Body *form-data* | Multipart form (text fields; file fields are skipped) |
| Body *GraphQL* | JSON body `{ "query": ..., "variables": ... }` |
| Auth Bearer / Basic | Bearer / Basic |
| Auth API Key | Header or query parameter |
| Auth inherited from folder / collection | Applied to each request |
| Collection variables `{{baseUrl}}` | Substituted with their values |
| "Automatically follow redirects" off | Follow redirects off |

Not imported — reported as warnings after the import: pre-request and test scripts, file uploads,
other auth types (OAuth 2, Digest, AWS…), variables that are not collection variables (for example
environment variables, which stay as `{{name}}` in the request), and HTTP methods Nest does not
support. Two requests with the same name get a `(2)` suffix. Requests saved in Postman without a URL
(for example "New Request") are imported with an empty URL, listed in a warning, so you can fill it in.
(Hand-written Nest JSON still needs a `url` for every new request.) Postman environment files and the
old v1 collection format are rejected with an explanation.

## Complete example

See [`examples/import-example.json`](../examples/import-example.json).
