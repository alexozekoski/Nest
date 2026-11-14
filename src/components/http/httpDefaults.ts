import { defaultAuth, defaultBody, defaultSettings } from '@/shared/defaults';
import type { BodyMode, HttpRequestDefinition, KeyValuePair } from '@/shared/types';
import { createId } from '@/utils/id';

export { HTTP_METHODS } from '@/shared/defaults';

export const BODY_MODES: { value: BodyMode; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'json', label: 'JSON' },
  { value: 'text', label: 'Text' },
  { value: 'xml', label: 'XML' },
  { value: 'form-urlencoded', label: 'Form URL-encoded' },
  { value: 'multipart', label: 'Multipart form' },
];

/** Common request header names offered as suggestions. */
export const HEADER_SUGGESTIONS = [
  'Accept',
  'Accept-Encoding',
  'Accept-Language',
  'Authorization',
  'Cache-Control',
  'Connection',
  'Content-Type',
  'Cookie',
  'If-Match',
  'If-None-Match',
  'Origin',
  'Referer',
  'User-Agent',
  'X-API-Key',
  'X-Request-ID',
  'X-Requested-With',
];

export function createPair(key = '', value = ''): KeyValuePair {
  return { id: createId(), key, value, enabled: true };
}

/** A new, empty request. */
export function createRequest(collectionId: string | null, name = 'New request'): HttpRequestDefinition {
  const now = new Date().toISOString();
  return {
    id: createId(),
    name,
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
}

/**
 * Fills fields missing from requests saved by older versions, so the editor can rely
 * on every property being present.
 */
export function normalizeRequest(input: Partial<HttpRequestDefinition>): HttpRequestDefinition {
  const base = createRequest(input.collectionId ?? null, input.name ?? 'Untitled request');
  return {
    ...base,
    ...input,
    id: input.id ?? base.id,
    body: { ...base.body, ...input.body },
    auth: { ...base.auth, ...input.auth },
    settings: { ...base.settings, ...input.settings },
    params: input.params ?? [],
    headers: input.headers ?? [],
  };
}

/** CSS class used to color a status code. */
export function statusClass(status: number): string {
  if (status >= 500) return 'status-5xx';
  if (status >= 400) return 'status-4xx';
  if (status >= 300) return 'status-3xx';
  if (status >= 200) return 'status-2xx';
  return 'status-1xx';
}
