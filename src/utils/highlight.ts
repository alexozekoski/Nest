/**
 * Tiny syntax highlighters for SQL, JSON and XML/HTML.
 *
 * Each function returns HTML with `<span class="tok-*">` wrappers. All text is escaped,
 * so the output is safe to bind with `v-html`. Colors live in `styles/theme.css`.
 */

export type CodeLanguage = 'sql' | 'json' | 'xml' | 'text';

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const span = (cls: string, text: string): string => `<span class="${cls}">${escapeHtml(text)}</span>`;

/* ---------------------------------- SQL ---------------------------------- */

const SQL_KEYWORDS = new Set(
  (
    'ADD ALL ALTER ANALYZE AND AS ASC AUTO_INCREMENT AUTOINCREMENT BEGIN BETWEEN BY CASCADE CASE CHECK COLUMN COMMIT ' +
    'CONSTRAINT CREATE CROSS DATABASE DEFAULT DELETE DESC DISTINCT DROP ELSE END EXISTS EXPLAIN FALSE FOREIGN FROM FULL ' +
    'GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERVAL INTO IS JOIN KEY LATERAL LEFT LIKE LIMIT NATURAL NOT ' +
    'NULL OFFSET ON OR ORDER OUTER OVER PARTITION PRAGMA PRIMARY REFERENCES RENAME REPLACE RETURNING REVOKE RIGHT ' +
    'ROLLBACK SCHEMA SELECT SET SHOW TABLE THEN TO TRANSACTION TRUE TRUNCATE UNION UNIQUE UPDATE USE USING VALUES VIEW ' +
    'WHEN WHERE WINDOW WITH'
  ).split(' '),
);

const SQL_PATTERN =
  /(--[^\n]*)|(\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*(?:'|$))|("(?:[^"]|"")*(?:"|$)|`[^`]*(?:`|$))|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_$]*)/g;

export function highlightSql(code: string): string {
  let html = '';
  let last = 0;
  for (const match of code.matchAll(SQL_PATTERN)) {
    const index = match.index ?? 0;
    const text = match[0];
    html += escapeHtml(code.slice(last, index));

    if (match[1] || match[2]) html += span('tok-comment', text);
    else if (match[3]) html += span('tok-string', text);
    else if (match[4]) html += span('tok-ident', text);
    else if (match[5]) html += span('tok-number', text);
    else if (SQL_KEYWORDS.has(text.toUpperCase())) html += span('tok-keyword', text);
    else if (code[index + text.length] === '(') html += span('tok-function', text);
    else html += escapeHtml(text);

    last = index + text.length;
  }
  return html + escapeHtml(code.slice(last));
}

/* ---------------------------------- JSON --------------------------------- */

const JSON_PATTERN = /("(?:\\.|[^"\\])*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b/g;

export function highlightJson(code: string): string {
  let html = '';
  let last = 0;
  for (const match of code.matchAll(JSON_PATTERN)) {
    const index = match.index ?? 0;
    html += escapeHtml(code.slice(last, index));

    if (match[1] && match[2]) html += span('tok-key', match[1]) + escapeHtml(match[2]);
    else if (match[1]) html += span('tok-string', match[1]);
    else if (match[3]) html += span('tok-number', match[3]);
    else if (match[4]) html += span('tok-keyword', match[4]);
    else if (match[5]) html += span('tok-null', match[5]);

    last = index + match[0].length;
  }
  return html + escapeHtml(code.slice(last));
}

/* ------------------------------- XML / HTML ------------------------------- */

const XML_PATTERN = /(<!--[\s\S]*?(?:-->|$))|(<[!?\/]?[\w:.-]*)|([\w:.-]+)(=)|("[^"]*"?|'[^']*'?)|(\/?>)/g;

export function highlightXml(code: string): string {
  let html = '';
  let last = 0;
  let insideTag = false;
  for (const match of code.matchAll(XML_PATTERN)) {
    const index = match.index ?? 0;
    html += escapeHtml(code.slice(last, index));

    if (match[1]) html += span('tok-comment', match[1]);
    else if (match[2]) {
      html += span('tok-tag', match[2]);
      insideTag = true;
    } else if (match[3] && insideTag) html += span('tok-attr', match[3]) + escapeHtml(match[4]);
    else if (match[5] && insideTag) html += span('tok-string', match[5]);
    else if (match[6]) {
      html += span('tok-tag', match[6]);
      insideTag = false;
    } else html += escapeHtml(match[0]);

    last = index + match[0].length;
  }
  return html + escapeHtml(code.slice(last));
}

export function highlight(code: string, language: CodeLanguage): string {
  switch (language) {
    case 'sql':
      return highlightSql(code);
    case 'json':
      return highlightJson(code);
    case 'xml':
      return highlightXml(code);
    default:
      return escapeHtml(code);
  }
}

/* -------------------------------- Formatting ------------------------------ */

/** Pretty-prints JSON; returns `null` when the text is not valid JSON. */
export function prettyJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Indents XML / HTML one tag per line. Best effort: never throws. */
export function prettyXml(text: string): string {
  const tokens = text
    .replace(/>\s+</g, '><')
    .split(/(<[^>]+>)/g)
    .map((t) => t.trim())
    .filter(Boolean);

  const lines: string[] = [];
  let depth = 0;
  const pad = () => '  '.repeat(depth);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const isTag = token.startsWith('<');
    const isClosing = token.startsWith('</');
    const isSpecial = /^<[!?]/.test(token);
    const isSelfClosing = token.endsWith('/>');
    const tagName = /^<\/?([\w:.-]+)/.exec(token)?.[1]?.toLowerCase() ?? '';

    if (!isTag) {
      lines.push(pad() + token);
    } else if (isClosing) {
      depth = Math.max(0, depth - 1);
      lines.push(pad() + token);
    } else if (isSpecial || isSelfClosing || VOID_ELEMENTS.has(tagName)) {
      lines.push(pad() + token);
    } else if (tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('<') && tokens[i + 2]?.startsWith('</')) {
      // <tag>text</tag> stays on one line.
      lines.push(pad() + token + tokens[i + 1] + tokens[i + 2]);
      i += 2;
    } else {
      lines.push(pad() + token);
      depth++;
    }
  }
  return lines.join('\n');
}
