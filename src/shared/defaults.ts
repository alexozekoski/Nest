/**
 * Default values shared by the renderer (new requests) and the main process (JSON import),
 * so both create requests with the same shape.
 */
import type { BodyMode, DatabaseType, HttpMethod, RequestAuth, RequestBody, RequestSettings } from './types';

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY', 'HEAD', 'OPTIONS'];

export const BODY_MODE_VALUES: BodyMode[] = ['none', 'json', 'text', 'xml', 'form-urlencoded', 'multipart'];

export const DATABASE_TYPES: DatabaseType[] = ['postgres', 'mysql', 'sqlite'];

/** Default port per network engine. */
export const DEFAULT_PORTS: Partial<Record<DatabaseType, number>> = { postgres: 5432, mysql: 3306 };

export function defaultBody(): RequestBody {
  return { mode: 'none', raw: '', form: [] };
}

export function defaultAuth(): RequestAuth {
  return { type: 'none', token: '', username: '', password: '' };
}

export function defaultSettings(): RequestSettings {
  return { timeoutMs: 30000, followRedirects: true };
}
