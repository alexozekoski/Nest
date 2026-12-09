/**
 * Assistant extension ("bridge"): rules shared by the main process (which listens on the local
 * channel) and the renderer (which runs the commands). See docs/BRIDGE.md.
 *
 * A client on this computer (the Claude extension, a script) sends commands over the channel.
 * What it may do is fixed here:
 *  - HTTP: list, read, add, change and delete saved requests and collections;
 *  - Database: read what the open tabs show, and add a new connection. Saved connections
 *    cannot be listed, read or changed;
 *  - SSH: list saved servers (never their passwords or keys), add a server, open, reconnect and
 *    close terminal tabs, and read, type into and run commands in them.
 *
 * Saved requests are sent with their real values (the user's choice: secrets are encrypted only
 * where Nest stores them). `***` in a change still keeps the saved value. The mask helpers below
 * are kept for callers that need a redacted copy.
 *
 * This file is compiled for both processes: no DOM or Node APIs here.
 */
import { BODY_MODE_VALUES, defaultAuth, defaultBody, defaultSettings, HTTP_METHODS } from './defaults';
import type {
  AuthType,
  BodyMode,
  BridgeScope,
  BridgeSettings,
  HttpMethod,
  HttpRequestDefinition,
  KeyValuePair,
  RequestAuth,
  RequestBody,
  RequestSettings,
} from './types';
import { parseQuery, splitUrl, withQuery } from './url';

/** Version of the protocol, returned by `help`. */
export const BRIDGE_PROTOCOL = 1;

/** The bridge starts on, with every area on; the user can turn it or any area off in the Bridge dialog. */
export const DEFAULT_BRIDGE_SETTINGS: BridgeSettings = {
  enabled: true,
  scopes: { http: true, database: true, ssh: true, terminal: true },
};

/** Error with a message meant for the bridge client. */
export class BridgeError extends Error {}

/* ---------------------------------------------------------------------------- */
/*                                   Commands                                    */
/* ---------------------------------------------------------------------------- */

export interface BridgeCommandInfo {
  /** Area that must be on; `null` for commands that are always allowed. */
  scope: BridgeScope | null;
  args: string;
  description: string;
}

export const BRIDGE_COMMANDS: Record<string, BridgeCommandInfo> = {
  help: { scope: null, args: '{}', description: 'Commands you may use now and the areas that are on.' },

  'http.collections.list': { scope: 'http', args: '{}', description: 'Collections, with how many requests each one has.' },
  'http.collections.create': { scope: 'http', args: '{ name }', description: 'Adds a collection.' },
  'http.collections.update': { scope: 'http', args: '{ id, name }', description: 'Renames a collection.' },
  'http.collections.delete': { scope: 'http', args: '{ id }', description: 'Deletes a collection and every request in it.' },
  'http.requests.list': {
    scope: 'http',
    args: '{ collectionId?, query?, limit? }',
    description: 'Saved requests (id, name, method, URL, collection). collectionId null = requests outside collections.',
  },
  'http.requests.get': { scope: 'http', args: '{ id }', description: 'One saved request with every field, tokens included.' },
  'http.requests.create': {
    scope: 'http',
    args: '{ name?, collectionId?, method?, url?, params?, headers?, body?, auth?, settings?, open? }',
    description: 'Adds a request. headers/params: [{ key, value, enabled? }] or { "Name": "value" }.',
  },
  'http.requests.update': {
    scope: 'http',
    args: '{ id, ...fields to change }',
    description: 'Changes a request. Only the fields you send change.',
  },
  'http.requests.delete': { scope: 'http', args: '{ id }', description: 'Deletes a request.' },

  'db.tabs.list': { scope: 'database', args: '{}', description: 'Open database tabs (tables and SQL editors).' },
  'db.tabs.get': {
    scope: 'database',
    args: '{ id, maxRows? }',
    description: 'What an open tab shows: the table page, or the SQL text and its results.',
  },
  'db.connections.create': {
    scope: 'database',
    args: '{ type, name?, host?, port?, user?, password?, database?, ssl?, filePath?, color?, test? }',
    description: 'Adds a new connection. Saved connections cannot be read or changed.',
  },

  'ssh.servers.list': { scope: 'ssh', args: '{}', description: 'Saved SSH servers (name, host, port, user; never their passwords or keys).' },
  'ssh.servers.create': {
    scope: 'ssh',
    args: '{ host, username, name?, port?, password?, privateKey?, passphrase?, color?, test?, open? }',
    description: 'Adds an SSH server. open: true also opens a terminal on it. Saved servers cannot be changed.',
  },
  'ssh.tabs.open': {
    scope: 'ssh',
    args: '{ serverId }',
    description: 'Opens a terminal tab on a saved server and waits until it is connected.',
  },
  'ssh.tabs.reconnect': { scope: 'ssh', args: '{ id }', description: 'Reconnects a terminal tab that was closed.' },
  'ssh.tabs.close': { scope: 'ssh', args: '{ id }', description: 'Closes a terminal tab (ends its session).' },
  'ssh.tabs.list': { scope: 'ssh', args: '{}', description: 'Open SSH terminal tabs.' },
  'ssh.tabs.read': { scope: 'ssh', args: '{ id, lines? }', description: 'The last lines of a terminal (default 100).' },
  'ssh.tabs.write': {
    scope: 'ssh',
    args: '{ id, text?, keys?, enter? }',
    description: 'Types into a terminal. keys: "enter", "tab", "up", "ctrl+c"... (one or a list).',
  },
  'ssh.tabs.run': {
    scope: 'ssh',
    args: '{ id, command, timeoutMs?, quietMs? }',
    description: 'Runs a command at the prompt and returns what it printed.',
  },

  'terminal.shells': {
    scope: 'terminal',
    args: '{}',
    description: 'Consoles of this computer that can be opened (Command Prompt, PowerShell, the user shell), and the platform.',
  },
  'terminal.tabs.open': {
    scope: 'terminal',
    args: '{ shell?, admin? }',
    description: 'Opens a console of this computer in a terminal tab. admin: true asks the user for administrator permission.',
  },
  'terminal.tabs.list': { scope: 'terminal', args: '{}', description: 'Open console tabs of this computer.' },
  'terminal.tabs.read': { scope: 'terminal', args: '{ id, lines? }', description: 'The last lines of a console (default 100).' },
  'terminal.tabs.write': {
    scope: 'terminal',
    args: '{ id, text?, keys?, enter? }',
    description: 'Types into a console. keys: "enter", "tab", "up", "ctrl+c"... (one or a list).',
  },
  'terminal.tabs.run': {
    scope: 'terminal',
    args: '{ id, command, timeoutMs?, quietMs? }',
    description: 'Runs a command at the console prompt and returns what it printed.',
  },
  'terminal.tabs.reconnect': { scope: 'terminal', args: '{ id }', description: 'Starts a console tab again after it ended.' },
  'terminal.tabs.close': { scope: 'terminal', args: '{ id }', description: 'Closes a console tab (ends the console).' },
};

/** Area of a command; `null` when always allowed; `undefined` for unknown commands. */
export function commandScope(command: string): BridgeScope | null | undefined {
  return Object.prototype.hasOwnProperty.call(BRIDGE_COMMANDS, command) ? BRIDGE_COMMANDS[command].scope : undefined;
}

/** Commands allowed with these settings. */
export function allowedCommands(settings: BridgeSettings): string[] {
  if (!settings.enabled) return [];
  return Object.keys(BRIDGE_COMMANDS).filter((name) => {
    const scope = BRIDGE_COMMANDS[name].scope;
    return scope === null || settings.scopes[scope];
  });
}

/** Example commands, shown by `help` and in the guide. */
export const BRIDGE_EXAMPLES: { command: string; args?: Record<string, unknown> }[] = [
  { command: 'help' },
  { command: 'http.requests.list', args: { query: 'users' } },
  { command: 'http.requests.get', args: { id: '<request id>' } },
  { command: 'http.requests.update', args: { id: '<request id>', name: 'List users', collectionId: '<collection id>' } },
  { command: 'http.requests.create', args: { name: 'Health', method: 'GET', url: 'https://api.example.com/health', headers: { Accept: 'application/json' } } },
  { command: 'db.tabs.get', args: { id: '<tab id>', maxRows: 50 } },
  { command: 'ssh.servers.list' },
  { command: 'ssh.tabs.open', args: { serverId: '<server id>' } },
  { command: 'ssh.tabs.run', args: { id: '<tab id>', command: 'df -h' } },
  { command: 'ssh.tabs.write', args: { id: '<tab id>', keys: 'ctrl+c' } },
  { command: 'terminal.tabs.open', args: { shell: 'powershell' } },
  { command: 'terminal.tabs.run', args: { id: '<tab id>', command: 'dir' } },
];

const SCOPE_TITLES: Record<BridgeScope, string> = { http: 'HTTP', database: 'Database', ssh: 'SSH', terminal: 'Terminal' };

/**
 * Markdown guide to the extension: protocol, the commands allowed now and the rules.
 */
export function bridgeGuide(settings: BridgeSettings, version: string): string {
  const allowed = allowedCommands(settings);
  const areas = (Object.keys(SCOPE_TITLES) as BridgeScope[])
    .map((scope) => `${SCOPE_TITLES[scope]}: ${settings.enabled && settings.scopes[scope] ? 'on' : 'off'}`)
    .join(' · ');
  const rows = Object.entries(BRIDGE_COMMANDS)
    .filter(([name]) => allowed.includes(name))
    .map(([name, info]) => `| \`${name}\` | \`${info.args}\` | ${info.description} |`);
  return [
    '# Nest extension',
    '',
    `How a script or an AI assistant works with the running Nest app (version ${version}).`,
    '',
    `**Extension:** ${settings.enabled ? 'on' : 'off (turn it on in Nest: "Extension" button in the top bar)'} · ${areas}`,
    '',
    '## How to send a command',
    '',
    'Nest listens on a local channel of this computer (a named pipe on Windows, a Unix socket on macOS',
    'and Linux; no network port). Send one JSON object per line:',
    '`{ "id": "<id>", "command": "<command>", "args": { ... } }`. Each answer is one line:',
    '`{ "id", "command", "ok": true, "data": ... }` or `{ "id", "command", "ok": false, "error": "..." }`.',
    '',
    'The Claude extension (`nest_*` tools) does this for you. From the Nest project folder you can also',
    'run `node scripts/bridge.js <command> \'<json args>\'`. `{ "command": "help" }` (or `/help`) answers',
    'with the commands allowed right now and examples.',
    '',
    '## Commands allowed now',
    '',
    ...(rows.length ? ['| Command | Arguments | What it does |', '| --- | --- | --- |', ...rows] : ['None: the extension is off.']),
    '',
    '## Rules',
    '',
    '- HTTP: saved requests come back with their real values, tokens included. Ask the user before deleting anything.',
    '- Database: only what the open tabs show can be read; `db.connections.create` adds a connection.',
    '  Saved connections can never be listed, read or changed.',
    '- SSH: `ssh.servers.list` shows saved servers without their passwords or keys; `ssh.servers.create`',
    '  adds one. `ssh.tabs.open` opens a terminal on a server. Everything typed is visible to the user.',
    '- Terminal: consoles of this computer (`terminal.tabs.open`, with `admin: true` for an administrator',
    '  console: the user approves it in Windows). Everything typed is visible to the user.',
    '',
    '## Examples',
    '',
    '```json',
    ...BRIDGE_EXAMPLES.map((example) => JSON.stringify({ id: 'q1', ...example })),
    '```',
    '',
  ].join('\n');
}

/** Normalises settings read from disk or received over IPC. */
export function normalizeBridgeSettings(input: unknown, base: BridgeSettings = DEFAULT_BRIDGE_SETTINGS): BridgeSettings {
  const value = isRecord(input) ? input : {};
  const scopes = isRecord(value.scopes) ? value.scopes : {};
  const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    enabled: flag(value.enabled, base.enabled),
    scopes: {
      http: flag(scopes.http, base.scopes.http),
      database: flag(scopes.database, base.scopes.database),
      ssh: flag(scopes.ssh, base.scopes.ssh),
      terminal: flag(scopes.terminal, base.scopes.terminal),
    },
  };
}

/** How long the main process waits for the renderer to answer a command. */
export function commandTimeoutMs(command: string, args: Record<string, unknown>): number {
  if (command === 'ssh.tabs.run' || command === 'terminal.tabs.run') return clampInt(args.timeoutMs, 10_000, 500, 60_000) + 5_000;
  // An administrator console waits for the user to answer the Windows prompt.
  if (command === 'terminal.tabs.open' && args.admin === true) return 130_000;
  if (command === 'terminal.tabs.open' || command === 'terminal.tabs.reconnect') return 45_000;
  if (command === 'db.connections.create' && args.test === true) return 45_000;
  if (command === 'ssh.tabs.open' || command === 'ssh.tabs.reconnect') return 45_000;
  if (command === 'ssh.servers.create' && (args.test === true || args.open === true)) return 70_000;
  return 20_000;
}

/* ---------------------------------------------------------------------------- */
/*                                Command files                                  */
/* ---------------------------------------------------------------------------- */

export interface BridgeRequest {
  /** Names the answer file: `out/<id>.json`. */
  id: string;
  command: string;
  args: Record<string, unknown>;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** A file-name-safe id: letters, digits, `.`, `_` and `-` (at most 80 characters). */
export function sanitizeBridgeId(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 80);
  return cleaned || 'request';
}

/**
 * Parses a command file. `fallbackId` (from the file name) is used when the file has no valid
 * `id`. Throws a {@link BridgeError} carrying the id to answer with.
 */
export function parseBridgeRequest(text: string, fallbackId: string): BridgeRequest {
  const safeFallback = sanitizeBridgeId(fallbackId);
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch (error) {
    throw Object.assign(new BridgeError(`The command file is not valid JSON: ${(error as Error).message}`), { id: safeFallback });
  }
  if (!isRecord(data)) throw Object.assign(new BridgeError('The command file must hold a JSON object.'), { id: safeFallback });
  const id = typeof data.id === 'string' && SAFE_ID.test(data.id) ? data.id : safeFallback;
  if (typeof data.command !== 'string' || !data.command.trim()) {
    throw Object.assign(new BridgeError('"command" is required, e.g. { "command": "help" }.'), { id });
  }
  if (data.args !== undefined && !isRecord(data.args)) {
    throw Object.assign(new BridgeError('"args" must be an object.'), { id });
  }
  return { id, command: normalizeCommand(data.command), args: (data.args as Record<string, unknown>) ?? {} };
}

/** `/help`, `?` and `--help` mean `help`; a leading `/` is accepted on every command. */
export function normalizeCommand(command: string): string {
  const name = command.trim().replace(/^\/+/, '');
  return ['?', '-h', '--help', ''].includes(name) ? 'help' : name;
}

/* ---------------------------------------------------------------------------- */
/*                                   Secrets                                     */
/* ---------------------------------------------------------------------------- */

export const REDACTED = '***';

/** Header, parameter and field names whose values are secrets. */
const SECRET_NAME =
  /^pass$|pass(word|phrase|wd)|secret|token|api[-_]?key|access[-_]?key|auth[-_]?key|authorization|cookie|credential|private[-_]?key|signature|^sig$|session[-_]?id|^sid$|^x-auth/i;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(safeDecode(name).trim());
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
}

const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/[^/?#@:]*:)([^/?#@]*)@/i;

/**
 * Hides the password of `user:password@` and the values of secret query parameters. When a
 * secret parameter is masked, a `#fragment` is masked too: a secret typed with a raw `#` in it
 * (e.g. `?token=ab#cd`) would otherwise show its end as the fragment.
 */
export function maskUrl(url: string): string {
  const masked = url.replace(USERINFO, (match, head: string, password: string) => (password ? `${head}${REDACTED}@` : match));
  const { base, query, hash } = splitUrl(masked);
  if (!query) return masked;
  let maskedAny = false;
  const parts = query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return part;
    const key = part.slice(0, eq);
    if (!isSecretName(key) || part.length <= eq + 1) return part;
    maskedAny = true;
    return `${key}=${REDACTED}`;
  });
  return `${base}?${parts.join('&')}${maskedAny && hash.length > 1 ? `#${REDACTED}` : hash}`;
}

function maskPairs(pairs: KeyValuePair[]): KeyValuePair[] {
  return pairs.map((pair) => (isSecretName(pair.key) && pair.value ? { ...pair, value: REDACTED } : { ...pair }));
}

/** `"key": "value"` pairs of JSON text. */
const JSON_STRING_PAIR = /("((?:[^"\\]|\\.)*)"\s*:\s*)"((?:[^"\\]|\\.)*)"/g;
/** `<key>value</key>` elements of XML text. */
const XML_ELEMENT = /<((?:[\w.-]+:)?([\w.-]+))(\s[^<>]*)?>([^<]+)<\/\1\s*>/g;

/** Hides secret values inside raw JSON or XML bodies. */
export function maskRawBody(raw: string): string {
  return raw
    .replace(JSON_STRING_PAIR, (match, head: string, key: string, value: string) =>
      isSecretName(key) && value ? `${head}"${REDACTED}"` : match,
    )
    .replace(XML_ELEMENT, (match, tag: string, local: string, attrs: string | undefined, value: string) =>
      isSecretName(local) && value.trim() ? `<${tag}${attrs ?? ''}>${REDACTED}</${tag}>` : match,
    );
}

/** Copy of a request with every secret replaced by `***`. */
export function maskRequest(request: HttpRequestDefinition): HttpRequestDefinition {
  return {
    ...request,
    url: maskUrl(request.url),
    params: maskPairs(request.params),
    headers: maskPairs(request.headers),
    body: { ...request.body, raw: maskRawBody(request.body.raw), form: maskPairs(request.body.form) },
    auth: {
      ...request.auth,
      token: request.auth.token ? REDACTED : '',
      password: request.auth.password ? REDACTED : '',
    },
    settings: { ...request.settings },
  };
}

const keepError = (where: string) =>
  new BridgeError(`${where}: there is no saved value to keep. *** only keeps a secret that is already saved.`);

/** Puts saved secrets back where the new URL has `***`. */
export function restoreUrl(next: string, original: string, where = 'url'): string {
  let result = next;
  const nextUser = USERINFO.exec(result);
  if (nextUser && nextUser[2] === REDACTED) {
    const saved = USERINFO.exec(original)?.[2];
    if (!saved) throw keepError(`${where} password`);
    result = result.replace(USERINFO, (_match, head: string) => `${head}${saved}@`);
  }
  const split = splitUrl(result);
  const { base, query } = split;
  let { hash } = split;
  if (hash === `#${REDACTED}`) {
    const savedHash = splitUrl(original).hash;
    if (savedHash.length <= 1 || savedHash === `#${REDACTED}`) throw keepError(`${where} fragment`);
    hash = savedHash;
  }
  if (!query.includes(REDACTED)) return `${base}${query ? `?${query}` : ''}${hash}`;
  const savedParams = parseQuery(splitUrl(original).query);
  const seen = new Map<string, number>();
  const parts = query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return part;
    const key = part.slice(0, eq);
    const id = safeDecode(key).toLowerCase();
    const occurrence = seen.get(id) ?? 0;
    seen.set(id, occurrence + 1);
    if (part.slice(eq + 1) !== REDACTED) return part;
    const saved = savedParams.filter((p) => safeDecode(p.key).toLowerCase() === id)[occurrence];
    if (!saved || !saved.value || saved.value === REDACTED) throw keepError(`${where} parameter "${safeDecode(key)}"`);
    return `${key}=${saved.value}`;
  });
  return `${base}?${parts.join('&')}${hash}`;
}

/** Puts saved values back into pairs whose value is `***` (matched by id, then by name). */
export function restorePairs(next: KeyValuePair[], original: KeyValuePair[], where: string): KeyValuePair[] {
  const seen = new Map<string, number>();
  return next.map((pair) => {
    const name = pair.key.trim().toLowerCase();
    const occurrence = seen.get(name) ?? 0;
    seen.set(name, occurrence + 1);
    if (pair.value !== REDACTED) return pair;
    const saved =
      original.find((p) => p.id === pair.id && p.key.trim().toLowerCase() === name) ??
      original.filter((p) => p.key.trim().toLowerCase() === name)[occurrence];
    if (!saved || !saved.value || saved.value === REDACTED) throw keepError(`${where} "${pair.key}"`);
    return { ...pair, value: saved.value };
  });
}

/** Puts saved values back where a raw JSON / XML body has `***`. */
export function restoreRawBody(next: string, original: string): string {
  if (!next.includes(REDACTED)) return next;
  const savedJson = new Map<string, string[]>();
  for (const match of original.matchAll(JSON_STRING_PAIR)) {
    savedJson.set(match[2], [...(savedJson.get(match[2]) ?? []), match[3]]);
  }
  const savedXml = new Map<string, string[]>();
  for (const match of original.matchAll(XML_ELEMENT)) {
    savedXml.set(match[1], [...(savedXml.get(match[1]) ?? []), match[4]]);
  }
  const seenJson = new Map<string, number>();
  const seenXml = new Map<string, number>();
  return next
    .replace(JSON_STRING_PAIR, (match, head: string, key: string, value: string) => {
      const occurrence = seenJson.get(key) ?? 0;
      seenJson.set(key, occurrence + 1);
      if (value !== REDACTED) return match;
      const saved = savedJson.get(key)?.[occurrence];
      if (!saved || saved === REDACTED) throw keepError(`body "${key}"`);
      return `${head}"${saved}"`;
    })
    .replace(XML_ELEMENT, (match, tag: string, _local: string, attrs: string | undefined, value: string) => {
      const occurrence = seenXml.get(tag) ?? 0;
      seenXml.set(tag, occurrence + 1);
      if (value !== REDACTED) return match;
      const saved = savedXml.get(tag)?.[occurrence];
      if (!saved || saved === REDACTED) throw keepError(`body <${tag}>`);
      return `<${tag}${attrs ?? ''}>${saved}</${tag}>`;
    });
}

/* ---------------------------------------------------------------------------- */
/*                         Building and changing requests                        */
/* ---------------------------------------------------------------------------- */

/** Fields a create or update may set. `id`, `createdAt` and `updatedAt` are accepted and ignored. */
const REQUEST_FIELDS = new Set(['name', 'collectionId', 'method', 'url', 'params', 'headers', 'body', 'auth', 'settings']);
const IGNORED_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'open', 'collection', 'unsavedChanges', 'isOpen']);
const AUTH_TYPES: AuthType[] = ['none', 'bearer', 'basic'];

/** An empty request, the starting point of `http.requests.create`. */
export function blankRequest(id: string, now: string): HttpRequestDefinition {
  return {
    id,
    name: 'New request',
    collectionId: null,
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: defaultBody(),
    auth: defaultAuth(),
    settings: defaultSettings(),
    createdAt: now,
    updatedAt: now,
  };
}

/** Accepts `[{ key, value, enabled? }]` or `{ "Name": "value" }`. */
function readPairs(value: unknown, where: string, createId: () => string): KeyValuePair[] {
  const fromEntry = (key: unknown, val: unknown, enabled: unknown, id: unknown, at: string): KeyValuePair => {
    if (typeof key !== 'string') throw new BridgeError(`${at}.key must be text.`);
    if (val !== undefined && val !== null && typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
      throw new BridgeError(`${at}.value must be text.`);
    }
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new BridgeError(`${at}.enabled must be true or false.`);
    return {
      id: typeof id === 'string' && id ? id : createId(),
      key,
      value: val === undefined || val === null ? '' : String(val),
      enabled: enabled ?? true,
    };
  };
  if (Array.isArray(value)) {
    return value.map((item, i) => {
      if (!isRecord(item)) throw new BridgeError(`${where}[${i}] must be an object like { "key": "...", "value": "..." }.`);
      return fromEntry(item.key ?? item.name, item.value, item.enabled, item.id, `${where}[${i}]`);
    });
  }
  if (isRecord(value)) return Object.entries(value).map(([key, val]) => fromEntry(key, val, undefined, undefined, `${where}.${key}`));
  throw new BridgeError(`${where} must be a list of { key, value } or an object of name: value.`);
}

/** New query parameters for a URL, reusing the ids of the saved ones and keeping disabled ones. */
function paramsFromUrl(url: string, saved: KeyValuePair[], createId: () => string): KeyValuePair[] {
  const pool = saved.filter((p) => p.enabled);
  const fromUrl = parseQuery(splitUrl(url).query).map(({ key, value }) => {
    const index = pool.findIndex((p) => p.key === key);
    const reused = index >= 0 ? pool.splice(index, 1)[0] : undefined;
    return { id: reused?.id ?? createId(), key, value, enabled: true };
  });
  return [...fromUrl, ...saved.filter((p) => !p.enabled)];
}

export interface RequestPatchOptions {
  createId: () => string;
  now: string;
  /** `true` when the collection exists (or is `null`). */
  collectionExists: (id: string | null) => boolean;
}

/**
 * Applies the fields of a create / update command to a request and returns the new request.
 * `***` values are replaced with the saved secrets of `original`. The URL and the query
 * parameter list are kept in sync like the editor does.
 */
export function applyRequestPatch(
  original: HttpRequestDefinition,
  patch: Record<string, unknown>,
  options: RequestPatchOptions,
): HttpRequestDefinition {
  for (const key of Object.keys(patch)) {
    if (!REQUEST_FIELDS.has(key) && !IGNORED_FIELDS.has(key)) {
      throw new BridgeError(`Unknown field "${key}". Fields: ${[...REQUEST_FIELDS].join(', ')}.`);
    }
  }
  const next: HttpRequestDefinition = JSON.parse(JSON.stringify(original));
  const { createId } = options;

  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string') throw new BridgeError('name must be text.');
    next.name = patch.name.trim() || 'Untitled request';
  }
  if (patch.collectionId !== undefined) {
    const id = patch.collectionId;
    if (id !== null && typeof id !== 'string') throw new BridgeError('collectionId must be a collection id or null.');
    if (!options.collectionExists(id)) throw new BridgeError(`No collection with id "${id}". Use http.collections.list.`);
    next.collectionId = id;
  }
  if (patch.method !== undefined) {
    const method = typeof patch.method === 'string' ? patch.method.trim().toUpperCase() : '';
    if (!HTTP_METHODS.includes(method as HttpMethod)) throw new BridgeError(`method must be one of ${HTTP_METHODS.join(', ')}.`);
    next.method = method as HttpMethod;
  }

  const hasUrl = patch.url !== undefined;
  const hasParams = patch.params !== undefined;
  if (hasUrl) {
    if (typeof patch.url !== 'string') throw new BridgeError('url must be text.');
    next.url = restoreUrl(patch.url.trim(), original.url);
  }
  if (hasParams) next.params = restorePairs(readPairs(patch.params, 'params', createId), original.params, 'params');
  if (hasUrl && !hasParams) next.params = paramsFromUrl(next.url, original.params, createId);
  if (hasParams && !hasUrl) next.url = withQuery(next.url, next.params.filter((p) => p.enabled && p.key));

  if (patch.headers !== undefined) {
    next.headers = restorePairs(readPairs(patch.headers, 'headers', createId), original.headers, 'header');
  }

  if (patch.body !== undefined) {
    if (!isRecord(patch.body)) throw new BridgeError('body must be an object like { "mode": "json", "raw": "{...}" }.');
    const body: RequestBody = next.body;
    const { mode, raw, form } = patch.body;
    if (mode !== undefined) {
      if (!BODY_MODE_VALUES.includes(mode as BodyMode)) throw new BridgeError(`body.mode must be one of ${BODY_MODE_VALUES.join(', ')}.`);
      body.mode = mode as BodyMode;
    }
    if (raw !== undefined) {
      if (typeof raw !== 'string') throw new BridgeError('body.raw must be text (JSON bodies too: send them as a string).');
      body.raw = restoreRawBody(raw, original.body.raw);
    }
    if (form !== undefined) body.form = restorePairs(readPairs(form, 'body.form', createId), original.body.form, 'body.form');
  }

  if (patch.auth !== undefined) {
    if (!isRecord(patch.auth)) throw new BridgeError('auth must be an object like { "type": "bearer", "token": "..." }.');
    const auth: RequestAuth = next.auth;
    const { type, token, username, password } = patch.auth;
    if (type !== undefined) {
      if (!AUTH_TYPES.includes(type as AuthType)) throw new BridgeError(`auth.type must be one of ${AUTH_TYPES.join(', ')}.`);
      auth.type = type as AuthType;
    }
    const text = (value: unknown, field: string, saved: string): string => {
      if (typeof value !== 'string') throw new BridgeError(`auth.${field} must be text.`);
      if (value !== REDACTED) return value;
      if (!saved) throw keepError(`auth.${field}`);
      return saved;
    };
    if (token !== undefined) auth.token = text(token, 'token', original.auth.token);
    if (username !== undefined) auth.username = text(username, 'username', original.auth.username);
    if (password !== undefined) auth.password = text(password, 'password', original.auth.password);
  }

  if (patch.settings !== undefined) {
    if (!isRecord(patch.settings)) throw new BridgeError('settings must be an object like { "timeoutMs": 30000 }.');
    const settings: RequestSettings = next.settings;
    const { timeoutMs, followRedirects } = patch.settings;
    if (timeoutMs !== undefined) {
      if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new BridgeError('settings.timeoutMs must be a number of milliseconds (0 = no timeout).');
      }
      settings.timeoutMs = Math.round(timeoutMs);
    }
    if (followRedirects !== undefined) {
      if (typeof followRedirects !== 'boolean') throw new BridgeError('settings.followRedirects must be true or false.');
      settings.followRedirects = followRedirects;
    }
  }

  next.updatedAt = options.now;
  return next;
}

/* ---------------------------------------------------------------------------- */
/*                                 Terminal input                                */
/* ---------------------------------------------------------------------------- */

const NAMED_KEYS: Record<string, string> = {
  enter: '\r',
  return: '\r',
  tab: '\t',
  space: ' ',
  escape: '\x1b',
  esc: '\x1b',
  backspace: '\x7f',
  delete: '\x1b[3~',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
};

/** Characters sent for a key name such as `enter`, `up`, `ctrl+c` or `ctrl+d`. */
export function keySequence(name: string): string {
  const key = name.trim().toLowerCase().replace(/\s+/g, '');
  if (NAMED_KEYS[key] !== undefined) return NAMED_KEYS[key];
  const ctrl = /^(?:ctrl|control|\^)\+?([a-z@[\\\]^_])$/.exec(key);
  if (ctrl) return String.fromCharCode(ctrl[1].toUpperCase().charCodeAt(0) & 0x1f);
  throw new BridgeError(`Unknown key "${name}". Keys: ${Object.keys(NAMED_KEYS).join(', ')}, ctrl+a … ctrl+z.`);
}

/** What `ssh.tabs.write` sends: `text`, then `keys`, then Enter when `enter` is true. */
export function terminalInput(args: Record<string, unknown>): string {
  let data = '';
  if (args.text !== undefined) {
    if (typeof args.text !== 'string') throw new BridgeError('text must be a string.');
    data += args.text;
  }
  if (args.keys !== undefined) {
    const keys = Array.isArray(args.keys) ? args.keys : [args.keys];
    for (const key of keys) {
      if (typeof key !== 'string') throw new BridgeError('keys must be a key name or a list of key names.');
      data += keySequence(key);
    }
  }
  if (args.enter === true) data += '\r';
  if (!data) throw new BridgeError('Nothing to type: give "text", "keys" and/or "enter": true.');
  if (data.length > 10_000) throw new BridgeError('At most 10000 characters can be typed at once.');
  return data;
}

/** Joins wrapped terminal rows into lines and trims their trailing spaces. */
export function joinTerminalRows(rows: { text: string; wrapped: boolean }[]): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.wrapped && lines.length) lines[lines.length - 1] += row.text;
    else lines.push(row.text);
  }
  return lines.map((line) => line.replace(/\s+$/, ''));
}

/** Plain text of raw terminal output: escape sequences removed, carriage-return overwrites applied. */
export function terminalText(raw: string): string {
  const withoutEscapes = raw
    // CSI (colors, cursor moves), OSC (window titles) and other two-character escapes.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');
  return withoutEscapes
    .split('\n')
    .map((line) => {
      const segments = line.replace(/\r+$/, '').split('\r');
      let text = segments[segments.length - 1];
      // Backspaces erase the previous character.
      while (/[^\x08]\x08/.test(text)) text = text.replace(/[^\x08]\x08/, '');
      return text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\s+$/, '');
    })
    .join('\n');
}

const MAX_RUN_OUTPUT = 200_000;

/**
 * Splits the lines a command run produced: the command line (echoed after the prompt), the
 * output, and the line the terminal ends on (normally the next prompt).
 */
export function splitRunLines(lines: string[]): { output: string; prompt: string } {
  if (lines.length <= 1) return { output: '', prompt: lines[0] ?? '' };
  const output = lines.slice(1, -1);
  while (output.length && !output[output.length - 1]) output.pop();
  let text = output.join('\n');
  if (text.length > MAX_RUN_OUTPUT) text = `… (first ${text.length - MAX_RUN_OUTPUT} characters left out)\n${text.slice(-MAX_RUN_OUTPUT)}`;
  return { output: text, prompt: lines[lines.length - 1] };
}

/* ---------------------------------------------------------------------------- */
/*                                    Helpers                                    */
/* ---------------------------------------------------------------------------- */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An integer argument within bounds, or `fallback` when absent. */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, number));
}

export function requireText(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || !value.trim()) throw new BridgeError(`"${name}" is required.`);
  return value.trim();
}

const MAX_TEXT = 20_000;

/** A database value as JSON: dates as ISO text, big integers as text, binary data described. */
export function toJsonValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}… (${value.length} characters)` : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Uint8Array) return { binary: true, bytes: value.byteLength };
  if (depth > 8) return '[nested too deep]';
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, toJsonValue(v, depth + 1)]));
  }
  return String(value);
}
