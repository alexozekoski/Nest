import type { HttpResponseData, HttpSendPayload, KeyValuePair, RequestAuth, RequestBody } from '../../src/shared/types';

/**
 * Executes HTTP requests from the main process using Node's built-in `fetch` (undici).
 *
 * Running requests here instead of in the renderer means there are no CORS
 * restrictions and every header can be set, just like in Postman.
 */
export class HttpClient {
  /** Abort controllers of requests in flight, keyed by execution id. */
  private readonly inFlight = new Map<string, AbortController>();

  async send(payload: HttpSendPayload): Promise<HttpResponseData> {
    const controller = new AbortController();
    this.inFlight.set(payload.executionId, controller);

    const timeoutMs = Math.max(0, Number(payload.settings.timeoutMs) || 0);
    const timer =
      timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs} ms.`)), timeoutMs)
        : null;

    try {
      const url = normalizeUrl(payload.url);
      const headers = buildHeaders(payload.headers);
      applyAuth(headers, payload.auth);
      const body = buildBody(payload.body, headers, payload.method);

      const started = performance.now();
      const response = await fetch(url, {
        method: payload.method,
        headers,
        body,
        redirect: payload.settings.followRedirects ? 'follow' : 'manual',
        signal: controller.signal,
      });
      const buffer = Buffer.from(await response.arrayBuffer());
      const durationMs = performance.now() - started;

      const contentType = response.headers.get('content-type') ?? '';
      const textual = isTextual(contentType, buffer);

      return {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
        body: textual ? decodeText(buffer, contentType) : buffer.toString('base64'),
        bodyEncoding: textual ? 'utf8' : 'base64',
        contentType,
        sizeBytes: buffer.byteLength,
        durationMs,
        url: response.url || url,
        redirected: response.redirected,
      };
    } catch (error) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        throw reason instanceof Error ? reason : new Error('Request cancelled.');
      }
      throw new Error(describeFetchError(error));
    } finally {
      if (timer) clearTimeout(timer);
      this.inFlight.delete(payload.executionId);
    }
  }

  /** Cancels a request in flight. Unknown ids are ignored. */
  cancel(executionId: string): void {
    this.inFlight.get(executionId)?.abort(new Error('Request cancelled.'));
  }
}

/** Adds `http://` when no scheme was typed and validates the URL. */
function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Enter a URL.');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${url.protocol}". Use http or https.`);
  }
  return url.toString();
}

function buildHeaders(pairs: KeyValuePair[]): Headers {
  const headers = new Headers();
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (!pair.enabled || !key) continue;
    try {
      headers.append(key, pair.value);
    } catch {
      throw new Error(`Invalid header: "${key}".`);
    }
  }
  return headers;
}

/** Adds the Authorization header unless the user already set one manually. */
function applyAuth(headers: Headers, auth: RequestAuth): void {
  if (headers.has('authorization')) return;
  if (auth.type === 'bearer' && auth.token.trim()) {
    headers.set('Authorization', `Bearer ${auth.token.trim()}`);
  } else if (auth.type === 'basic' && (auth.username || auth.password)) {
    const encoded = Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64');
    headers.set('Authorization', `Basic ${encoded}`);
  }
}

/**
 * Builds the request body and sets a sensible Content-Type when none was given.
 * GET and HEAD requests never carry a body (fetch does not allow it).
 */
function buildBody(body: RequestBody, headers: Headers, method: string): string | URLSearchParams | FormData | undefined {
  if (method === 'GET' || method === 'HEAD') return undefined;

  const setDefaultType = (type: string) => {
    if (!headers.has('content-type')) headers.set('Content-Type', type);
  };
  const enabledFields = body.form.filter((f) => f.enabled && f.key.trim());

  switch (body.mode) {
    case 'json':
      setDefaultType('application/json');
      return body.raw;
    case 'text':
      setDefaultType('text/plain; charset=utf-8');
      return body.raw;
    case 'xml':
      setDefaultType('application/xml');
      return body.raw;
    case 'form-urlencoded': {
      const params = new URLSearchParams();
      for (const field of enabledFields) params.append(field.key.trim(), field.value);
      setDefaultType('application/x-www-form-urlencoded');
      return params.toString();
    }
    case 'multipart': {
      const form = new FormData();
      for (const field of enabledFields) form.append(field.key.trim(), field.value);
      // fetch must generate the multipart boundary itself.
      headers.delete('content-type');
      return form;
    }
    default:
      return undefined;
  }
}

const TEXT_TYPE = /^(text\/|application\/(json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql|ld\+json|x-ndjson|yaml|x-yaml|problem\+json|problem\+xml)|.*\+(json|xml))/i;

/** Decides whether a body should be shown as text or treated as binary. */
function isTextual(contentType: string, buffer: Buffer): boolean {
  if (TEXT_TYPE.test(contentType) || /charset=/i.test(contentType)) return true;
  if (contentType) return false;
  // No content type: treat as text unless it contains NUL bytes.
  return !buffer.subarray(0, 1024).includes(0);
}

/** Decodes a text body using the charset announced in Content-Type (UTF-8 by default). */
function decodeText(buffer: Buffer, contentType: string): string {
  const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1]?.toLowerCase();
  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(buffer);
    } catch {
      /* unknown charset: fall back to UTF-8 */
    }
  }
  return buffer.toString('utf8');
}

/** Turns undici's generic "fetch failed" into something actionable. */
function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message === 'bad port') {
    return 'This port is blocked by the fetch standard\'s "bad ports" list (e.g. 1, 6000, 6665-6669). Use another port.';
  }
  if (cause instanceof Error) {
    const code = (cause as NodeJS.ErrnoException).code;
    switch (code) {
      case 'ECONNREFUSED':
        return `Connection refused: nothing is listening at that address (${cause.message}).`;
      case 'ENOTFOUND':
        return `Host not found: check the domain name (${cause.message}).`;
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT':
        return `Connection timed out (${cause.message}).`;
      case 'CERT_HAS_EXPIRED':
      case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      case 'SELF_SIGNED_CERT_IN_CHAIN':
      case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
        return `TLS certificate problem: ${cause.message}`;
      default:
        return `${error.message}: ${cause.message}`;
    }
  }
  return error.message;
}
