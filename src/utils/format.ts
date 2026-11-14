/** Display helpers shared by the database grids and the HTTP response viewer. */

/** `1536` → `1.5 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** `1234.5` → `1.23 s`, `12.3` → `12 ms`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** `12345` → `12,345`. */
export function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

/** Short form for tight spaces: `950` → `950`, `1240` → `1.2k`, `3400000` → `3.4M`. */
export function formatCompact(value: number): string {
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ];
  for (const [size, suffix] of units) {
    if (value >= size * 0.9995) {
      const scaled = value / size;
      return `${scaled >= 100 ? Math.round(scaled) : Number(scaled.toFixed(1))}${suffix}`;
    }
  }
  return String(Math.round(value));
}

export type CellKind = 'null' | 'binary' | 'json' | 'boolean' | 'number' | 'text';

/** How a database value should be rendered in a grid cell. */
export function describeCell(value: unknown): { text: string; kind: CellKind } {
  if (value === null || value === undefined) return { text: 'NULL', kind: 'null' };
  if (value instanceof Uint8Array) return { text: `[binary ${formatBytes(value.byteLength)}]`, kind: 'binary' };
  if (typeof value === 'boolean') return { text: String(value), kind: 'boolean' };
  if (typeof value === 'number' || typeof value === 'bigint') return { text: String(value), kind: 'number' };
  if (value instanceof Date) return { text: value.toISOString(), kind: 'text' };
  if (typeof value === 'object') return { text: JSON.stringify(value), kind: 'json' };
  return { text: String(value), kind: 'text' };
}

/** Text placed in the cell editor when editing starts. `NULL` starts empty. */
export function cellEditText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return describeCell(value).text;
}

/** Truncates long text for one-line previews. */
export function truncate(text: string, max = 200): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
