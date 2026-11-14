import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BODY_MODE_VALUES, DEFAULT_PORTS, HTTP_METHODS, defaultAuth, defaultBody, defaultSettings } from '../../src/shared/defaults';
import type {
  BodyMode,
  ConnectionConfig,
  DatabaseType,
  HttpMethod,
  HttpRequestDefinition,
  ImportSummary,
  KeyValuePair,
  RequestAuth,
  RequestBody,
  RequestCollection,
  RequestSettings,
} from '../../src/shared/types';
import { parseQuery, splitUrl, withQuery } from '../../src/shared/url';
import type { ConnectionRepository } from '../storage/ConnectionRepository';
import { convertPostmanCollection, EMPTY_URL_ALLOWED, isPostmanCollection, isPostmanEnvironment, isPostmanV1 } from './postman';
import type { RequestRepository } from '../storage/RequestRepository';

/**
 * Imports requests, collections and database connections described in JSON.
 *
 * The accepted format is documented in `docs/IMPORT_FORMAT.md`. In short, the input can be:
 *  - a document `{ "connections": [...], "collections": [...], "requests": [...] }`;
 *  - a single request, collection or connection object;
 *  - an array mixing them;
 *  - a Postman collection export (v2.0 / v2.1), converted by `postman.ts`.
 *
 * Imports are all-or-nothing: everything is validated first and nothing is written when
 * any item is invalid. Items with the same `id`, or the same name (in the same collection
 * for requests), are updated instead of duplicated, so a file can be re-imported safely.
 */

/** Largest JSON accepted (protects the UI from accidental huge files). */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Thrown when the JSON cannot be imported. `problems` lists every issue with its location. */
export class ImportValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`The JSON could not be imported:\n- ${problems.join('\n- ')}`);
    this.name = 'ImportValidationError';
  }
}

type JsonObject = Record<string, unknown>;

interface ConnectionInput {
  path: string;
  fields: Partial<ConnectionConfig>;
  /** An invalid "type" was already reported while parsing. */
  typeReported?: boolean;
}

interface RequestInput {
  path: string;
  /** Postman requests saved without a URL are imported with an empty one. */
  allowEmptyUrl?: boolean;
  /** Collection name (standalone requests only). */
  collection?: string;
  fields: Partial<Omit<HttpRequestDefinition, 'settings'>> & { settings?: Partial<RequestSettings> };
}

interface CollectionInput {
  path: string;
  id?: string;
  name: string;
  requests: RequestInput[];
}

/** Validated, normalised content of an import. */
export interface ImportPlan {
  connections: ConnectionInput[];
  collections: CollectionInput[];
  requests: RequestInput[];
  /** Non-blocking notes, e.g. Postman features that were skipped. */
  warnings: string[];
}

const DATABASE_ALIASES: Record<string, DatabaseType> = {
  postgres: 'postgres',
  postgresql: 'postgres',
  pg: 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
};

const DATABASE_URL = /^(postgres(?:ql)?|mysql|mariadb|sqlite3?):/i;
/** Fields that only exist on connections / on requests, used to recognise objects. */
const CONNECTION_FIELDS = ['filePath', 'file', 'host', 'port', 'database', 'db', 'user', 'username', 'password', 'ssl'];
const REQUEST_FIELDS = ['params', 'query', 'headers', 'body', 'json', 'auth', 'settings', 'collection'];

/* ========================================================================== */
/*                                  Parsing                                   */
/* ========================================================================== */

/** Parses and validates JSON text. Throws {@link ImportValidationError}. */
export function parseImport(text: string): ImportPlan {
  const { plan, problems } = analyseImport(text);
  if (problems.length) throw new ImportValidationError(problems);
  return plan;
}

/**
 * Parses JSON text into a plan and lists the problems found. Unreadable JSON is reported on
 * its own; otherwise every item is parsed so that all problems can be reported together.
 */
function analyseImport(text: string): { plan: ImportPlan; problems: string[] } {
  const plan: ImportPlan = { connections: [], collections: [], requests: [], warnings: [] };
  if (Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES) {
    return { plan, problems: ['The JSON is larger than 5 MB.'] };
  }

  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    return { plan, problems: [`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }

  const problems: string[] = [];

  // Postman exports are converted to Nest collections first.
  if (isPostmanV1(data)) {
    return { plan, problems: ['This is a Postman collection v1 file. In Postman, export the collection as "Collection v2.1" and import that file.'] };
  }
  if (isPostmanEnvironment(data)) {
    return { plan, problems: ['This is a Postman environment, not a collection. Nest has no environments yet: import the collection file instead.'] };
  }
  const convertPostman = (value: unknown): unknown => {
    if (!isPostmanCollection(value)) return value;
    const { collection, warnings } = convertPostmanCollection(value);
    plan.warnings.push(...warnings);
    return collection;
  };
  data = Array.isArray(data) ? data.map(convertPostman) : convertPostman(data);

  const addItem = (item: unknown, at: string, forced?: 'connection' | 'collection' | 'request') => {
    if (!isObject(item)) {
      problems.push(`${at}: expected an object.`);
      return;
    }
    const kind = forced ?? detectKind(item);
    if (kind === 'connection') plan.connections.push(parseConnection(item, at, problems));
    else if (kind === 'collection') plan.collections.push(parseCollection(item, at, problems));
    else if (kind === 'request') plan.requests.push(parseRequest(item, at, problems, true));
    else problems.push(`${at}: cannot tell if this is a request, a collection or a connection (add "url", "requests" or "type").`);
  };

  if (Array.isArray(data)) {
    data.forEach((item, i) => addItem(item, `[${i}]`));
  } else if (isObject(data) && Object.keys(data).length === 0) {
    // Empty object: reported below as "Nothing to import".
  } else if (isObject(data) && isDocument(data)) {
    const sections: [string, 'connection' | 'collection' | 'request'][] = [
      ['connections', 'connection'],
      ['collections', 'collection'],
      ['requests', 'request'],
    ];
    for (const [key, kind] of sections) {
      const value = data[key];
      if (value === undefined) continue;
      if (!Array.isArray(value)) {
        problems.push(`${key}: expected an array.`);
        continue;
      }
      value.forEach((item, i) => addItem(item, `${key}[${i}]`, kind));
    }
  } else if (isObject(data)) {
    addItem(data, 'root');
  } else {
    problems.push('Expected a JSON object or array.');
  }

  const total = plan.connections.length + plan.collections.length + plan.requests.length;
  if (!problems.length && total === 0) problems.push('Nothing to import: no requests, collections or connections found.');
  return { plan, problems };
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{ "requests": [...] }` without a name is a document; with a name it is a collection. */
function isDocument(data: JsonObject): boolean {
  if ('connections' in data || 'collections' in data) return true;
  return 'requests' in data && !('name' in data);
}

function detectKind(item: JsonObject): 'connection' | 'collection' | 'request' | null {
  if (typeof item.type === 'string' && DATABASE_ALIASES[item.type.toLowerCase()]) return 'connection';
  if (Array.isArray(item.requests)) return 'collection';
  if (typeof item.url === 'string' && DATABASE_URL.test(item.url)) return 'connection';
  if (typeof item.url === 'string' || typeof item.method === 'string') return 'request';
  if (CONNECTION_FIELDS.some((key) => key in item)) return 'connection';
  // Partial updates such as { "name": "List users", "headers": {...} } are requests too.
  if (REQUEST_FIELDS.some((key) => key in item)) return 'request';
  return null;
}

function optionalString(item: JsonObject, keys: string[], at: string, problems: string[]): string | undefined {
  for (const key of keys) {
    const value = item[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    problems.push(`${at}.${key}: expected a string.`);
    return undefined;
  }
  return undefined;
}

/* ------------------------------- Connections ------------------------------ */

function parseConnection(item: JsonObject, at: string, problems: string[]): ConnectionInput {
  const fields: Partial<ConnectionConfig> = {};
  let typeReported = false;

  // Optional connection string: postgres://user:pass@host:5432/db?sslmode=require, sqlite:///C:/data/app.db
  if (typeof item.url === 'string' && DATABASE_URL.test(item.url)) {
    try {
      const url = new URL(item.url);
      const scheme = url.protocol.replace(/:$/, '').toLowerCase();
      fields.type = DATABASE_ALIASES[scheme];
      if (fields.type === 'sqlite') {
        const file = decodeURIComponent(url.pathname || url.host);
        fields.filePath = /^\/[A-Za-z]:/.test(file) ? file.slice(1) : file;
      } else {
        if (url.hostname) fields.host = url.hostname;
        if (url.port) fields.port = Number(url.port);
        if (url.username) fields.user = decodeURIComponent(url.username);
        if (url.password) fields.password = decodeURIComponent(url.password);
        const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
        if (database) fields.database = database;
        const sslMode = (url.searchParams.get('sslmode') ?? url.searchParams.get('ssl') ?? '').toLowerCase();
        if (sslMode) fields.ssl = !['disable', 'false', '0', 'off'].includes(sslMode);
      }
    } catch {
      problems.push(`${at}.url: invalid connection URL.`);
    }
  }

  if (item.type !== undefined) {
    const type = typeof item.type === 'string' ? DATABASE_ALIASES[item.type.toLowerCase()] : undefined;
    if (type) fields.type = type;
    else {
      problems.push(`${at}.type: unknown database type ${JSON.stringify(item.type)} (use postgres, mysql or sqlite).`);
      typeReported = true;
    }
  }

  const id = optionalString(item, ['id'], at, problems);
  if (id) fields.id = id;
  const name = optionalString(item, ['name'], at, problems);
  if (name?.trim()) fields.name = name.trim();
  const host = optionalString(item, ['host'], at, problems);
  if (host !== undefined) fields.host = host;
  const user = optionalString(item, ['user', 'username'], at, problems);
  if (user !== undefined) fields.user = user;
  const password = optionalString(item, ['password'], at, problems);
  if (password !== undefined) fields.password = password;
  const database = optionalString(item, ['database', 'db'], at, problems);
  if (database !== undefined) fields.database = database;
  const filePath = optionalString(item, ['filePath', 'file', 'path'], at, problems);
  if (filePath !== undefined) fields.filePath = filePath;
  const color = optionalString(item, ['color'], at, problems);
  if (color !== undefined) fields.color = color;

  if (item.port !== undefined && item.port !== null) {
    const port = Number(item.port);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) fields.port = port;
    else problems.push(`${at}.port: must be a number between 1 and 65535.`);
  }
  if (item.ssl !== undefined && item.ssl !== null) {
    if (typeof item.ssl === 'boolean') fields.ssl = item.ssl;
    else problems.push(`${at}.ssl: expected true or false.`);
  }

  return { path: at, fields, typeReported };
}

/* -------------------------------- Requests -------------------------------- */

function parseCollection(item: JsonObject, at: string, problems: string[]): CollectionInput {
  const name = optionalString(item, ['name'], at, problems)?.trim() ?? '';
  if (!name) problems.push(`${at}.name: a collection needs a name.`);
  const requests = Array.isArray(item.requests) ? item.requests : [];
  return {
    path: at,
    id: optionalString(item, ['id'], at, problems),
    name,
    requests: requests
      .map((request, i) => {
        const where = `${at}.requests[${i}]`;
        if (isObject(request)) return parseRequest(request, where, problems, false);
        problems.push(`${where}: expected an object.`);
        return null;
      })
      .filter((r): r is RequestInput => r !== null),
  };
}

function parseRequest(item: JsonObject, at: string, problems: string[], standalone: boolean): RequestInput {
  const fields: RequestInput['fields'] = {};

  const id = optionalString(item, ['id'], at, problems);
  if (id) fields.id = id;
  const name = optionalString(item, ['name'], at, problems);
  if (name?.trim()) fields.name = name.trim();

  const url = optionalString(item, ['url'], at, problems);
  if (url !== undefined) fields.url = url.trim();

  if (item.method !== undefined) {
    const method = typeof item.method === 'string' ? (item.method.toUpperCase() as HttpMethod) : undefined;
    if (method && HTTP_METHODS.includes(method)) fields.method = method;
    else problems.push(`${at}.method: must be one of ${HTTP_METHODS.join(', ')}.`);
  }

  const params = parsePairs(item.params ?? item.query, `${at}.params`, problems);
  if (params) fields.params = params;
  const headers = parsePairs(item.headers, `${at}.headers`, problems);
  if (headers) fields.headers = headers;

  // "json": {...} directly on the request is a shortcut for "body": { "json": {...} }.
  const bodySource = item.body !== undefined ? item.body : item.json !== undefined ? { json: item.json } : undefined;
  const body = parseBody(bodySource, `${at}.body`, problems);
  if (body) fields.body = body;

  const auth = parseAuth(item.auth, `${at}.auth`, problems);
  if (auth) fields.auth = auth;

  if (item.settings !== undefined) {
    if (!isObject(item.settings)) {
      problems.push(`${at}.settings: expected an object.`);
    } else {
      const settings: Partial<RequestSettings> = {};
      if (item.settings.timeoutMs !== undefined) {
        const timeout = Number(item.settings.timeoutMs);
        if (Number.isFinite(timeout) && timeout >= 0) settings.timeoutMs = Math.round(timeout);
        else problems.push(`${at}.settings.timeoutMs: must be a number ≥ 0.`);
      }
      if (item.settings.followRedirects !== undefined) {
        if (typeof item.settings.followRedirects === 'boolean') settings.followRedirects = item.settings.followRedirects;
        else problems.push(`${at}.settings.followRedirects: expected true or false.`);
      }
      fields.settings = settings;
    }
  }

  const collection = standalone ? optionalString(item, ['collection'], at, problems)?.trim() : undefined;
  const allowEmptyUrl = (item as Record<string | symbol, unknown>)[EMPTY_URL_ALLOWED] === true;
  return { path: at, collection: collection || undefined, fields, ...(allowEmptyUrl ? { allowEmptyUrl } : {}) };
}

/** Accepts `{ "Key": "value" }`, `[{ "key": "...", "value": "...", "enabled": true }]` or `[["Key", "value"]]`. */
function parsePairs(value: unknown, at: string, problems: string[]): KeyValuePair[] | undefined {
  if (value === undefined || value === null) return undefined;
  const toText = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

  if (Array.isArray(value)) {
    const pairs: KeyValuePair[] = [];
    value.forEach((entry, i) => {
      if (Array.isArray(entry) && entry.length >= 1) {
        pairs.push({ id: randomUUID(), key: toText(entry[0]), value: toText(entry[1]), enabled: true });
      } else if (isObject(entry) && (typeof entry.key === 'string' || typeof entry.name === 'string')) {
        pairs.push({
          id: randomUUID(),
          key: String(entry.key ?? entry.name),
          value: toText(entry.value),
          enabled: entry.enabled !== false && entry.disabled !== true,
        });
      } else {
        problems.push(`${at}[${i}]: expected { "key": ..., "value": ... } or ["key", "value"].`);
      }
    });
    return pairs;
  }
  if (isObject(value)) {
    return Object.entries(value).map(([key, v]) => ({ id: randomUUID(), key, value: toText(v), enabled: true }));
  }
  problems.push(`${at}: expected an object or an array.`);
  return undefined;
}

function parseBody(value: unknown, at: string, problems: string[]): RequestBody | undefined {
  if (value === undefined) return undefined;
  const raw = (mode: BodyMode, text: string): RequestBody => ({ mode, raw: text, form: [] });
  const asJsonText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

  if (value === null) return defaultBody();
  if (typeof value === 'string') return raw(isJson(value) ? 'json' : 'text', value);
  if (Array.isArray(value) || typeof value === 'number' || typeof value === 'boolean') return raw('json', JSON.stringify(value, null, 2));
  if (!isObject(value)) {
    problems.push(`${at}: unsupported body.`);
    return undefined;
  }

  if ('mode' in value) {
    const mode = value.mode as BodyMode;
    if (!BODY_MODE_VALUES.includes(mode)) {
      problems.push(`${at}.mode: must be one of ${BODY_MODE_VALUES.join(', ')}.`);
      return undefined;
    }
    return {
      mode,
      raw: value.raw === undefined || value.raw === null ? '' : asJsonText(value.raw),
      form: parsePairs(value.form, `${at}.form`, problems) ?? [],
    };
  }
  if ('json' in value) return raw('json', asJsonText(value.json));
  if ('text' in value) return raw('text', String(value.text ?? ''));
  if ('xml' in value) return raw('xml', String(value.xml ?? ''));
  if ('form' in value || 'urlencoded' in value) {
    return { mode: 'form-urlencoded', raw: '', form: parsePairs(value.form ?? value.urlencoded, `${at}.form`, problems) ?? [] };
  }
  if ('multipart' in value) {
    return { mode: 'multipart', raw: '', form: parsePairs(value.multipart, `${at}.multipart`, problems) ?? [] };
  }
  // Any other object is the JSON payload itself.
  return raw('json', JSON.stringify(value, null, 2));
}

function parseAuth(value: unknown, at: string, problems: string[]): RequestAuth | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === 'none') return defaultAuth();
  if (typeof value === 'string') return { ...defaultAuth(), type: 'bearer', token: value };
  if (!isObject(value)) {
    problems.push(`${at}: expected an object.`);
    return undefined;
  }
  if ('bearer' in value) return { ...defaultAuth(), type: 'bearer', token: String(value.bearer ?? '') };
  if ('basic' in value) {
    const basic = isObject(value.basic) ? value.basic : {};
    return { ...defaultAuth(), type: 'basic', username: String(basic.username ?? ''), password: String(basic.password ?? '') };
  }
  const type = value.type;
  if (type === 'none') return defaultAuth();
  if (type === 'bearer') return { ...defaultAuth(), type, token: String(value.token ?? '') };
  if (type === 'basic') {
    return { ...defaultAuth(), type, username: String(value.username ?? ''), password: String(value.password ?? '') };
  }
  problems.push(`${at}: use { "type": "bearer", "token": "..." } or { "type": "basic", "username": "...", "password": "..." }.`);
  return undefined;
}

function isJson(text: string): boolean {
  const start = text.trimStart()[0];
  if (start !== '{' && start !== '[') return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/* ========================================================================== */
/*                                  Applying                                  */
/* ========================================================================== */

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Copies only the properties that are defined. */
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface ImportOptions {
  /**
   * Only add connections: never update a saved one, even with the same id or name. Used for
   * files dropped in the inbox, which any program (or an AI assistant) can write.
   */
  addConnectionsOnly?: boolean;
}

export class ImportService {
  constructor(
    private readonly connections: ConnectionRepository,
    private readonly requests: RequestRepository,
  ) {}

  /**
   * Imports JSON text.
   * @param baseDir Folder used to resolve relative SQLite file paths (the JSON file's folder).
   */
  importText(text: string, source: string, baseDir?: string, options: ImportOptions = {}): ImportSummary {
    const { plan, problems } = analyseImport(text);
    if (problems.length && !plan.connections.length && !plan.collections.length && !plan.requests.length) {
      throw new ImportValidationError(problems);
    }
    // Validation continues with what could be parsed, so every problem is reported at once.
    return this.apply(plan, source, baseDir, problems, options);
  }

  importFile(filePath: string): ImportSummary {
    const text = fs.readFileSync(filePath, 'utf8');
    return this.importText(text, path.basename(filePath), path.dirname(filePath));
  }

  private apply(plan: ImportPlan, source: string, baseDir: string | undefined, problems: string[], options: ImportOptions): ImportSummary {
    const now = new Date().toISOString();
    const summary: ImportSummary = {
      source,
      connections: { created: 0, updated: 0 },
      collections: { created: 0 },
      requests: { created: 0, updated: 0 },
      requestIds: [],
      connectionIds: [],
      warnings: plan.warnings,
    };

    /* ---- Phase 1: build the new state in memory and validate everything ---- */

    // In add-only mode saved connections are never looked at, so none can be changed.
    const existingConnections = options.addConnectionsOnly ? [] : this.connections.list();
    const connectionsToSave: ConnectionConfig[] = [];

    for (const input of plan.connections) {
      const fields = options.addConnectionsOnly ? { ...input.fields, id: undefined } : input.fields;
      const findIn = (list: ConnectionConfig[]) =>
        list.find((c) => fields.id !== undefined && c.id === fields.id) ??
        list.find((c) => fields.name !== undefined && sameName(c.name, fields.name));
      const planned = findIn(connectionsToSave);
      const existing = planned ?? findIn(existingConnections);

      const merged: ConnectionConfig = existing
        ? { ...existing, ...defined(fields) }
        : { id: fields.id ?? '', name: '', type: fields.type ?? 'postgres', createdAt: '', updatedAt: '', ...defined(fields) };

      if (!existing && !fields.type && !input.typeReported) problems.push(`${input.path}.type is required for a new connection (postgres, mysql or sqlite).`);

      if (merged.type === 'sqlite') {
        if (!merged.filePath?.trim()) {
          problems.push(`${input.path}.filePath is required for a SQLite connection.`);
        } else if (!path.isAbsolute(merged.filePath)) {
          if (baseDir) merged.filePath = path.resolve(baseDir, merged.filePath);
          else problems.push(`${input.path}.filePath must be an absolute path.`);
        }
      } else {
        merged.host = merged.host?.trim() || 'localhost';
        merged.port = merged.port ?? DEFAULT_PORTS[merged.type];
      }
      if (!merged.name.trim()) {
        merged.name =
          merged.type === 'sqlite'
            ? path.basename(merged.filePath ?? 'SQLite database')
            : `${merged.host}${merged.database ? `/${merged.database}` : ''}`;
      }

      if (planned) connectionsToSave[connectionsToSave.indexOf(planned)] = merged;
      else {
        connectionsToSave.push(merged);
        if (existing) summary.connections.updated++;
        else summary.connections.created++;
      }
    }

    const store = this.requests.load();

    const ensureCollection = (name: string, id?: string): RequestCollection => {
      const found =
        store.collections.find((c) => id !== undefined && c.id === id) ?? store.collections.find((c) => sameName(c.name, name));
      if (found) return found;
      const collection: RequestCollection = { id: id ?? randomUUID(), name, createdAt: now };
      store.collections.push(collection);
      summary.collections.created++;
      return collection;
    };

    const upsertRequest = (input: RequestInput, collectionId: string | null) => {
      const { fields } = input;
      const existing =
        store.requests.find((r) => fields.id !== undefined && r.id === fields.id) ??
        store.requests.find((r) => fields.name !== undefined && r.collectionId === collectionId && sameName(r.name, fields.name));

      const base: HttpRequestDefinition = existing ?? {
        id: fields.id ?? randomUUID(),
        name: '',
        collectionId,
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

      const { settings, params, ...rest } = fields;
      const merged: HttpRequestDefinition = {
        ...base,
        ...defined(rest),
        settings: { ...base.settings, ...defined(settings ?? {}) },
        collectionId,
        updatedAt: now,
      };

      if (!merged.url && !input.allowEmptyUrl) {
        problems.push(`${input.path}.url is required.`);
        return;
      }

      // Query parameters: those already in the URL plus the "params" given (same key = override).
      if (fields.url !== undefined || params) {
        const fromUrl: KeyValuePair[] = parseQuery(splitUrl(merged.url).query).map((p) => ({
          id: randomUUID(),
          key: p.key,
          value: p.value,
          enabled: true,
        }));
        const given = params ?? [];
        const combined = [...fromUrl.filter((p) => !given.some((g) => g.enabled && g.key === p.key)), ...given];
        const keptDisabled = params ? [] : base.params.filter((p) => !p.enabled);
        merged.params = [...combined, ...keptDisabled];
        merged.url = withQuery(merged.url, merged.params.filter((p) => p.enabled && p.key.trim()));
      }

      if (!merged.name.trim()) merged.name = `${merged.method} ${splitUrl(merged.url).base.replace(/^[a-z]+:\/\//i, '')}`;

      if (existing) {
        store.requests[store.requests.indexOf(existing)] = merged;
        summary.requests.updated++;
      } else {
        store.requests.push(merged);
        summary.requests.created++;
      }
      summary.requestIds.push(merged.id);
    };

    for (const collection of plan.collections) {
      if (!collection.name) continue;
      const target = ensureCollection(collection.name, collection.id);
      for (const request of collection.requests) upsertRequest(request, target.id);
    }
    for (const request of plan.requests) {
      const collectionId = request.collection ? ensureCollection(request.collection).id : null;
      upsertRequest(request, collectionId);
    }

    if (problems.length) throw new ImportValidationError(problems);

    /* ---- Phase 2: write ---- */

    for (const connection of connectionsToSave) {
      summary.connectionIds.push(this.connections.save(connection).id);
    }
    if (plan.collections.length || plan.requests.length) this.requests.save(store);
    return summary;
  }
}

/** One-line description, e.g. "2 requests (1 new, 1 updated), 1 connection". */
export function describeSummary(summary: ImportSummary): string {
  const part = (count: number, word: string, created: number, updated: number) =>
    count ? `${count} ${word}${count === 1 ? '' : 's'}${updated ? ` (${created} new, ${updated} updated)` : ''}` : '';
  const requests = summary.requests.created + summary.requests.updated;
  const connections = summary.connections.created + summary.connections.updated;
  return (
    [
      part(requests, 'request', summary.requests.created, summary.requests.updated),
      part(summary.collections.created, 'new collection', summary.collections.created, 0),
      part(connections, 'connection', summary.connections.created, summary.connections.updated),
    ]
      .filter(Boolean)
      .join(', ') || 'nothing changed'
  );
}

/** Names (object keys, header / parameter / variable names) whose values are secrets. */
const SECRET_KEY = /^pass$|pass(word|phrase|wd)$|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|signature/i;
/** Keys that hold flags or settings rather than secrets, even though they match {@link SECRET_KEY}. */
const NOT_SECRET = new Set(['passwordEncrypted', 'tokenType', 'token_type']);
const REDACTED = '***';

/** Removes credentials from a URL: the `user:password@` password and secret query parameters. */
function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    let changed = false;
    if (url.password) {
      url.password = REDACTED;
      changed = true;
    }
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_KEY.test(name)) {
        url.searchParams.set(name, REDACTED);
        changed = true;
      }
    }
    return changed ? url.toString() : value;
  } catch {
    return value;
  }
}

/**
 * Copy of an imported JSON safe to keep on disk (the inbox archive). Passwords, tokens, API
 * keys, private keys, secret headers, query parameters and variables, Postman auth values and
 * credentials inside URLs are replaced with `***`.
 */
export function redactSecrets(text: string): string {
  try {
    const redact = (value: unknown, parent?: Record<string, unknown>): unknown => {
      if (Array.isArray(value)) return value.map((item) => redact(item, parent));
      if (typeof value === 'string') return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? redactUrl(value) : value;
      if (!isObject(value)) return value;

      // `{ key, value }` / `{ name, value }` pairs: headers, query params, variables, Postman auth.
      const pairName = typeof value.key === 'string' ? value.key : typeof value.name === 'string' ? value.name : undefined;
      const secretPair =
        pairName !== undefined &&
        'value' in value &&
        (SECRET_KEY.test(pairName) || (parent?.type === 'apikey' && pairName === 'value'));

      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => {
          if (secretPair && key === 'value') return [key, v === '' ? v : REDACTED];
          if (!NOT_SECRET.has(key) && SECRET_KEY.test(key) && (typeof v === 'string' || typeof v === 'number')) {
            return [key, v === '' ? v : REDACTED];
          }
          return [key, redact(v, value)];
        }),
      );
    };
    return `${JSON.stringify(redact(JSON.parse(text.replace(/^\uFEFF/, ''))), null, 2)}\n`;
  } catch {
    return text;
  }
}
