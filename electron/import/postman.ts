import { HTTP_METHODS } from '../../src/shared/defaults';
import type { HttpMethod } from '../../src/shared/types';
import { splitUrl } from '../../src/shared/url';

/**
 * Converts Postman collections (format v2.0 and v2.1, the "Export" format of Postman) into
 * Nest's import format, so they go through the same validation and upsert logic.
 *
 * Mapping:
 *  - the collection becomes a Nest collection; nested folders become a name prefix
 *    ("Users / Get user"), since Nest collections are flat;
 *  - method, URL, query parameters (including disabled ones), headers, path variables (`:id`);
 *  - bodies: raw (JSON / XML / text), x-www-form-urlencoded, form-data (text fields), GraphQL;
 *  - auth: Bearer, Basic, API Key (as a header or query parameter), inherited from the
 *    collection and folders like in Postman;
 *  - collection variables (`{{baseUrl}}`) are substituted.
 *
 * Not supported (reported as warnings): pre-request / test scripts, file uploads, other auth
 * types (OAuth 2, Digest, AWS...), variables not defined in the collection, and HTTP methods
 * Nest does not have.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string =>
  value === undefined || value === null ? '' : typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);

/** `true` for a Postman collection v2.x export. */
/**
 * Marks converted requests that have no URL. Postman lets you save a request before typing its
 * URL ("New Request"); such requests are imported with an empty URL instead of failing the import.
 * A symbol cannot come from JSON text, so hand-written imports still require a URL.
 */
export const EMPTY_URL_ALLOWED = Symbol('emptyUrlAllowed');

export function isPostmanCollection(data: unknown): data is Json {
  return isObject(data) && isObject(data.info) && Array.isArray(data.item);
}

/** `true` for the legacy Postman collection v1 format. */
export function isPostmanV1(data: unknown): boolean {
  return isObject(data) && Array.isArray(data.requests) && (Array.isArray(data.order) || Array.isArray(data.folders));
}

/** `true` for a Postman environment export. */
export function isPostmanEnvironment(data: unknown): boolean {
  return isObject(data) && Array.isArray(data.values) && ('_postman_variable_scope' in data || '_postman_exported_using' in data);
}

export interface PostmanConversion {
  /** Nest collection object: `{ name, requests: [...] }`. */
  collection: Json;
  warnings: string[];
}

interface Pair {
  key: string;
  value: string;
  enabled: boolean;
}

export function convertPostmanCollection(data: Json): PostmanConversion {
  const info = isObject(data.info) ? data.info : {};
  const collectionName = asText(info.name).trim() || 'Postman collection';

  const variables = new Map<string, string>();
  for (const variable of asArray(data.variable)) {
    if (isObject(variable) && typeof variable.key === 'string' && !variable.disabled) {
      variables.set(variable.key, asText(variable.value));
    }
  }

  const unresolved = new Set<string>();
  const skippedAuth = new Set<string>();
  const skippedMethods: string[] = [];
  const withoutUrl: string[] = [];
  let scripts = 0;
  let files = 0;

  /** Replaces `{{name}}` with collection variables; unknown names are kept and reported. */
  const resolve = (text: string): string =>
    text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, key: string) => {
      const value = variables.get(key);
      if (value !== undefined) return value;
      unresolved.add(key);
      return match;
    });

  const usedNames = new Map<string, number>();
  const uniqueName = (name: string): string => {
    const key = name.toLowerCase();
    const count = (usedNames.get(key) ?? 0) + 1;
    usedNames.set(key, count);
    return count === 1 ? name : `${name} (${count})`;
  };

  /** Postman auth helper values: `[{ key, value }]` (v2.1) or `{ key: value }` (v2.0). */
  const authParam = (list: unknown, name: string): string => {
    if (Array.isArray(list)) {
      const entry = list.find((e) => isObject(e) && e.key === name);
      return isObject(entry) ? resolve(asText(entry.value)) : '';
    }
    return isObject(list) ? resolve(asText(list[name])) : '';
  };

  const toPairs = (list: unknown, options: { skipFiles?: boolean } = {}): Pair[] => {
    const pairs: Pair[] = [];
    for (const entry of asArray(list)) {
      if (!isObject(entry) || typeof entry.key !== 'string') continue;
      if (options.skipFiles && entry.type === 'file') {
        files++;
        continue;
      }
      pairs.push({ key: resolve(entry.key), value: resolve(asText(entry.value)), enabled: entry.disabled !== true });
    }
    return pairs;
  };

  const headerPairs = (header: unknown): Pair[] => {
    if (typeof header === 'string') {
      // v2.0 allows headers as a single "Key: value\n..." string.
      return header
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const colon = line.indexOf(':');
          return { key: resolve(colon >= 0 ? line.slice(0, colon).trim() : line), value: resolve(colon >= 0 ? line.slice(colon + 1).trim() : ''), enabled: true };
        });
    }
    return toPairs(header);
  };

  const buildUrl = (url: Json): string => {
    const protocol = asText(url.protocol);
    const host = Array.isArray(url.host) ? url.host.map(asText).join('.') : asText(url.host);
    const port = url.port ? `:${asText(url.port)}` : '';
    const pathPart = Array.isArray(url.path) ? url.path.map(asText).join('/') : asText(url.path);
    return `${protocol ? `${protocol}://` : ''}${host}${port}${pathPart ? `/${pathPart.replace(/^\//, '')}` : ''}`;
  };

  const convertRequest = (item: Json, prefix: string[], inheritedAuth: Json | undefined): Json | null => {
    const request: Json = typeof item.request === 'string' ? { url: item.request, method: 'GET' } : isObject(item.request) ? item.request : {};
    const baseName = asText(item.name).trim() || 'Untitled request';
    const fullName = [...prefix, baseName].join(' / ');

    const method = (asText(request.method) || 'GET').toUpperCase();
    if (!HTTP_METHODS.includes(method as HttpMethod)) {
      skippedMethods.push(`${fullName} (${method})`);
      return null;
    }

    /* URL, query and path variables */
    let rawUrl = '';
    let query: Pair[] | undefined;
    if (typeof request.url === 'string') {
      rawUrl = request.url;
    } else if (isObject(request.url)) {
      const url = request.url;
      rawUrl = asText(url.raw) || buildUrl(url);
      if (Array.isArray(url.query)) query = toPairs(url.query);
      for (const variable of asArray(url.variable)) {
        if (!isObject(variable) || typeof variable.key !== 'string' || variable.value === undefined) continue;
        const escaped = variable.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        rawUrl = rawUrl.replace(new RegExp(`:${escaped}(?=[/?#]|$)`, 'g'), asText(variable.value));
      }
    }
    rawUrl = resolve(rawUrl).trim();

    const converted: Json = { name: uniqueName(fullName), method };
    if (!rawUrl) {
      (converted as Record<string | symbol, unknown>)[EMPTY_URL_ALLOWED] = true;
      withoutUrl.push(String(converted.name));
    }
    if (query) {
      // Postman keeps disabled parameters in url.query; the raw URL only has the enabled ones.
      const { base, hash } = splitUrl(rawUrl);
      converted.url = `${base}${hash}`;
      converted.params = query;
    } else {
      converted.url = rawUrl;
    }

    const headers = headerPairs(request.header);

    /* Body */
    const body = request.body;
    if (isObject(body) && body.disabled !== true) {
      const mode = asText(body.mode);
      if (mode === 'raw') {
        const raw = resolve(asText(body.raw));
        const options = isObject(body.options) && isObject(body.options.raw) ? body.options.raw : {};
        const language = asText(options.language).toLowerCase();
        const looksJson = (() => {
          try {
            JSON.parse(raw);
            return /^\s*[[{]/.test(raw);
          } catch {
            return false;
          }
        })();
        const bodyMode = language === 'json' || (!language && looksJson) ? 'json' : language === 'xml' ? 'xml' : 'text';
        converted.body = { mode: bodyMode, raw, form: [] };
        if (language === 'html' && !headers.some((h) => h.key.toLowerCase() === 'content-type')) {
          headers.push({ key: 'Content-Type', value: 'text/html', enabled: true });
        }
      } else if (mode === 'urlencoded') {
        converted.body = { mode: 'form-urlencoded', raw: '', form: toPairs(body.urlencoded) };
      } else if (mode === 'formdata') {
        converted.body = { mode: 'multipart', raw: '', form: toPairs(body.formdata, { skipFiles: true }) };
      } else if (mode === 'graphql' && isObject(body.graphql)) {
        let variablesValue: unknown = {};
        const rawVariables = resolve(asText(body.graphql.variables)).trim();
        if (rawVariables) {
          try {
            variablesValue = JSON.parse(rawVariables);
          } catch {
            variablesValue = rawVariables;
          }
        }
        converted.body = {
          mode: 'json',
          raw: JSON.stringify({ query: resolve(asText(body.graphql.query)), variables: variablesValue }, null, 2),
          form: [],
        };
      } else if (mode === 'file') {
        files++;
      }
    }

    /* Auth (request → folder → collection) */
    const auth = isObject(request.auth) ? request.auth : inheritedAuth;
    if (auth) {
      const type = asText(auth.type).toLowerCase();
      if (type === 'bearer') {
        converted.auth = { type: 'bearer', token: authParam(auth.bearer, 'token') };
      } else if (type === 'basic') {
        converted.auth = { type: 'basic', username: authParam(auth.basic, 'username'), password: authParam(auth.basic, 'password') };
      } else if (type === 'apikey') {
        const key = authParam(auth.apikey, 'key');
        const value = authParam(auth.apikey, 'value');
        const where = authParam(auth.apikey, 'in') || 'header';
        if (key) {
          if (where === 'query') converted.params = [...((converted.params as Pair[] | undefined) ?? []), { key, value, enabled: true }];
          else headers.push({ key, value, enabled: true });
        }
      } else if (type && type !== 'noauth' && type !== 'inherit') {
        skippedAuth.add(type);
      }
    }

    converted.headers = headers;

    const behavior = isObject(item.protocolProfileBehavior) ? item.protocolProfileBehavior : {};
    if (behavior.followRedirects === false) converted.settings = { followRedirects: false };

    return converted;
  };

  const requests: Json[] = [];
  const walk = (items: unknown[], prefix: string[], inheritedAuth: Json | undefined) => {
    for (const item of items) {
      if (!isObject(item)) continue;
      if (asArray(item.event).length) scripts++;
      if (Array.isArray(item.item)) {
        const folderAuth = isObject(item.auth) ? item.auth : inheritedAuth;
        walk(item.item, [...prefix, asText(item.name).trim() || 'Folder'], folderAuth);
      } else if (item.request !== undefined) {
        const converted = convertRequest(item, prefix, inheritedAuth);
        if (converted) requests.push(converted);
      }
    }
  };
  if (asArray(data.event).length) scripts++;
  walk(data.item as unknown[], [], isObject(data.auth) ? data.auth : undefined);

  const warnings: string[] = [];
  if (unresolved.size) {
    const names = [...unresolved].map((n) => `{{${n}}}`).join(', ');
    warnings.push(
      `Postman variables not defined in the collection were left as-is: ${names}. Replace them in the requests before sending (Nest has no environments yet).`,
    );
  }
  if (scripts) warnings.push('Pre-request and test scripts are not supported and were skipped.');
  if (files) warnings.push(`${files} file upload field(s) were skipped (only text fields are supported).`);
  if (skippedAuth.size) warnings.push(`Unsupported auth types were skipped: ${[...skippedAuth].join(', ')}.`);
  if (skippedMethods.length) warnings.push(`Requests with unsupported HTTP methods were skipped: ${skippedMethods.join('; ')}.`);
  if (withoutUrl.length) {
    warnings.push(`${withoutUrl.length} request(s) have no URL in Postman and were imported with an empty URL: ${withoutUrl.join('; ')}.`);
  }

  return { collection: { name: collectionName, requests }, warnings };
}
