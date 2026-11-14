/**
 * Helpers that keep the URL bar and the query-parameter table in sync.
 * Shared by the renderer (request editor) and the main process (JSON import).
 *
 * Values are kept exactly as typed (no percent-encoding); the main process encodes the
 * final URL when the request is sent, the same way Postman does.
 */

export interface UrlParts {
  /** Everything before `?`. */
  base: string;
  /** Query string without the leading `?`. */
  query: string;
  /** Fragment including the leading `#`, or an empty string. */
  hash: string;
}

export function splitUrl(url: string): UrlParts {
  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const queryIndex = withoutHash.indexOf('?');
  return queryIndex >= 0
    ? { base: withoutHash.slice(0, queryIndex), query: withoutHash.slice(queryIndex + 1), hash }
    : { base: withoutHash, query: '', hash };
}

/** `a=1&b=2` → `[{ key: 'a', value: '1' }, { key: 'b', value: '2' }]`. */
export function parseQuery(query: string): { key: string; value: string }[] {
  if (!query) return [];
  return query
    .split('&')
    .filter((part) => part.length > 0)
    .map((part) => {
      const eq = part.indexOf('=');
      return eq >= 0 ? { key: part.slice(0, eq), value: part.slice(eq + 1) } : { key: part, value: '' };
    });
}

export function buildQuery(pairs: { key: string; value: string }[]): string {
  return pairs.map((p) => (p.value === '' ? p.key : `${p.key}=${p.value}`)).join('&');
}

/** Rebuilds a URL with a new query string, keeping base and fragment. */
export function withQuery(url: string, pairs: { key: string; value: string }[]): string {
  const { base, hash } = splitUrl(url);
  const query = buildQuery(pairs);
  return `${base}${query ? `?${query}` : ''}${hash}`;
}
