import type { HttpRequestDefinition } from '@/shared/types';

/** Quotes a value for a POSIX shell. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Converts a request into an equivalent `curl` command line. */
export function toCurl(request: HttpRequestDefinition): string {
  const parts = ['curl', '-X', request.method, shellQuote(request.url)];
  const headers = request.headers.filter((h) => h.enabled && h.key.trim());
  const hasHeader = (name: string) => headers.some((h) => h.key.trim().toLowerCase() === name);

  for (const header of headers) parts.push('-H', shellQuote(`${header.key.trim()}: ${header.value}`));

  if (!hasHeader('authorization')) {
    if (request.auth.type === 'bearer' && request.auth.token) {
      parts.push('-H', shellQuote(`Authorization: Bearer ${request.auth.token}`));
    } else if (request.auth.type === 'basic') {
      parts.push('-u', shellQuote(`${request.auth.username}:${request.auth.password}`));
    }
  }

  const { body } = request;
  const allowsBody = request.method !== 'GET' && request.method !== 'HEAD';
  if (allowsBody) {
    const contentTypes: Record<string, string> = {
      json: 'application/json',
      text: 'text/plain',
      xml: 'application/xml',
    };
    if (body.mode in contentTypes) {
      if (!hasHeader('content-type')) parts.push('-H', shellQuote(`Content-Type: ${contentTypes[body.mode]}`));
      parts.push('--data-raw', shellQuote(body.raw));
    } else if (body.mode === 'form-urlencoded') {
      for (const field of body.form.filter((f) => f.enabled && f.key.trim())) {
        parts.push('--data-urlencode', shellQuote(`${field.key.trim()}=${field.value}`));
      }
    } else if (body.mode === 'multipart') {
      for (const field of body.form.filter((f) => f.enabled && f.key.trim())) {
        parts.push('-F', shellQuote(`${field.key.trim()}=${field.value}`));
      }
    }
  }

  if (request.settings.followRedirects) parts.push('-L');
  return parts.join(' ');
}
