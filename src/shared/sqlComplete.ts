/**
 * SQL autocompletion: given the editor text, the caret position and what is known about the
 * database (tables, views, columns), returns the word to replace and ranked suggestions.
 *
 * Pure functions, shared by the renderer (SQL editor) and the tests. The context rules are
 * deliberately simple heuristics, not a SQL parser:
 *  - after FROM / JOIN / INTO / UPDATE / TABLE ... → tables first;
 *  - after SELECT / WHERE / ON / SET / BY / AND ... → columns of the tables in the statement first;
 *  - after `name.` → columns of that table or alias (or tables of that schema);
 *  - nothing inside strings and comments.
 */
import type { DatabaseType } from './types';

export type SqlCompletionKind = 'keyword' | 'function' | 'table' | 'view' | 'column' | 'schema';

export interface SqlCompletionItem {
  label: string;
  kind: SqlCompletionKind;
  /** Text inserted in place of the current word. */
  insertText: string;
  /** Short extra info shown on the right (column type, schema...). */
  detail?: string;
  /** Moves the caret back this many characters after inserting (e.g. 1 to land inside "()"). */
  caretOffset?: number;
}

export interface SqlSchemaTable {
  schema: string;
  name: string;
  type: 'table' | 'view';
}

export interface SqlSchemaInfo {
  dialect: DatabaseType;
  /** Schema whose tables need no qualification (public, main, the MySQL database). */
  defaultSchema?: string;
  schemas: string[];
  tables: SqlSchemaTable[];
  /** Columns per table, keyed by {@link tableKey}. Missing = not loaded yet. */
  columns: Record<string, { name: string; type: string }[]>;
}

export interface SqlCompletionResult {
  /** Range of the text replaced by the chosen item. */
  from: number;
  to: number;
  items: SqlCompletionItem[];
  /** Tables used by the statement whose columns are not loaded yet. */
  missingColumns: SqlSchemaTable[];
}

export const tableKey = (schema: string, name: string): string => `${schema}.${name}`.toLowerCase();

const KEYWORDS = [
  'SELECT', 'DISTINCT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'LIKE', 'BETWEEN', 'EXISTS',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'AS', 'JOIN', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN',
  'CROSS JOIN', 'ON', 'USING', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'ASC', 'DESC', 'UNION',
  'UNION ALL', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'CREATE TABLE', 'ALTER TABLE',
  'DROP TABLE', 'TRUNCATE', 'ADD COLUMN', 'DROP COLUMN', 'RENAME', 'PRIMARY KEY', 'FOREIGN KEY', 'REFERENCES',
  'DEFAULT', 'UNIQUE', 'CREATE INDEX', 'CREATE VIEW', 'DROP VIEW', 'BEGIN', 'COMMIT', 'ROLLBACK', 'WITH',
  'EXPLAIN', 'TRUE', 'FALSE', 'IF EXISTS', 'IF NOT EXISTS',
];
const DIALECT_KEYWORDS: Record<DatabaseType, string[]> = {
  postgres: ['ILIKE', 'RETURNING', 'SERIAL', 'BIGSERIAL', 'JSONB', 'ON CONFLICT', 'DO NOTHING', 'EXPLAIN ANALYZE'],
  mysql: ['SHOW TABLES', 'SHOW DATABASES', 'DESCRIBE', 'AUTO_INCREMENT', 'ON DUPLICATE KEY UPDATE', 'ENGINE'],
  sqlite: ['PRAGMA', 'AUTOINCREMENT', 'RETURNING', 'VACUUM', 'WITHOUT ROWID'],
};
const FUNCTIONS = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'NULLIF', 'LOWER', 'UPPER', 'LENGTH', 'TRIM', 'SUBSTR', 'REPLACE', 'ROUND', 'ABS', 'CAST'];
const DIALECT_FUNCTIONS: Record<DatabaseType, string[]> = {
  postgres: ['NOW', 'DATE_TRUNC', 'TO_CHAR', 'STRING_AGG', 'ARRAY_AGG', 'JSONB_BUILD_OBJECT', 'GEN_RANDOM_UUID', 'EXTRACT'],
  mysql: ['NOW', 'CONCAT', 'DATE_FORMAT', 'GROUP_CONCAT', 'IFNULL', 'JSON_EXTRACT', 'UUID', 'CURDATE'],
  sqlite: ['DATE', 'DATETIME', 'STRFTIME', 'IFNULL', 'GROUP_CONCAT', 'JSON_EXTRACT', 'TYPEOF', 'RANDOM'],
};

/** Keywords after which a table name is expected. */
const TABLE_CONTEXT = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE', 'TRUNCATE', 'DESCRIBE', 'REFERENCES', 'EXISTS']);
/** Keywords after which a column (or expression) is expected. */
const COLUMN_CONTEXT = new Set(['SELECT', 'DISTINCT', 'WHERE', 'AND', 'OR', 'ON', 'SET', 'BY', 'HAVING', 'NOT', 'WHEN', 'THEN', 'ELSE', 'CASE', 'RETURNING', 'USING', 'IN']);
/** Words that are never table aliases. */
const NOT_ALIAS = new Set([
  'WHERE', 'ON', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'SET', 'VALUES', 'ORDER', 'GROUP',
  'LIMIT', 'OFFSET', 'HAVING', 'UNION', 'USING', 'NATURAL', 'RETURNING', 'SELECT', 'AS', 'DEFAULT', 'WINDOW',
]);
const ALL_KEYWORDS = new Set(KEYWORDS.flatMap((k) => k.split(' ')).concat(...Object.values(DIALECT_KEYWORDS).map((l) => l.flatMap((k) => k.split(' ')))));

const IDENT = '[A-Za-z_][\\w$]*';
const QUOTED = '"(?:[^"]|"")+"|`[^`]+`|\\[[^\\]]+\\]';
const NAME = `(?:${QUOTED}|${IDENT})`;

/** Removes identifier quotes: `"My Table"` → `My Table`. */
export function unquote(name: string): string {
  if (/^".*"$/.test(name)) return name.slice(1, -1).replace(/""/g, '"');
  if (/^`.*`$/.test(name) || /^\[.*\]$/.test(name)) return name.slice(1, -1);
  return name;
}

/** Quotes an identifier when the dialect needs it (special characters, upper case in PostgreSQL, keywords). */
export function quoteIdentifier(name: string, dialect: DatabaseType): string {
  const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !ALL_KEYWORDS.has(name.toUpperCase());
  const caseSafe = dialect !== 'postgres' || name === name.toLowerCase();
  if (plain && caseSafe) return name;
  return dialect === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}

/** Bounds of the statement around the caret (split on `;` outside strings and comments). */
function statementBounds(text: string, cursor: number): { start: number; end: number } {
  let start = 0;
  let end = text.length;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === ';') {
      if (i < cursor) start = i + 1;
      else {
        end = i;
        break;
      }
    }
  }
  return { start, end };
}

/** `true` when the caret is inside a string literal or a `--` / `/* *\/` comment. */
function inStringOrComment(statementBefore: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < statementBefore.length; i++) {
    const ch = statementBefore[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'") quote = "'";
    else if (ch === '-' && statementBefore[i + 1] === '-') {
      const nl = statementBefore.indexOf('\n', i);
      if (nl < 0) return true;
      i = nl;
    } else if (ch === '/' && statementBefore[i + 1] === '*') {
      const close = statementBefore.indexOf('*/', i + 2);
      if (close < 0) return true;
      i = close + 1;
    }
  }
  return quote !== null;
}

interface TableRefInStatement {
  table: SqlSchemaTable;
  alias?: string;
}

/** Finds the tables a statement uses (FROM / JOIN / UPDATE / INTO, comma lists) and their aliases. */
export function tablesInStatement(statement: string, info: SqlSchemaInfo): TableRefInStatement[] {
  const found: TableRefInStatement[] = [];
  const ref = `(${NAME}(?:\\s*\\.\\s*${NAME})?)(?:\\s+(?:AS\\s+)?(${IDENT}))?`;
  const head = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+${ref}((?:\\s*,\\s*${ref})*)`, 'gi');
  const tail = new RegExp(`\\s*,\\s*${ref}`, 'gi');
  const add = (rawName: string, alias: string | undefined) => {
    const parts = rawName.split(/\s*\.\s*/).map(unquote);
    const name = parts[parts.length - 1];
    const schema = parts.length > 1 ? parts[0] : undefined;
    const table = resolveTable(info, name, schema);
    if (!table) return;
    const cleanAlias = alias && !NOT_ALIAS.has(alias.toUpperCase()) ? alias : undefined;
    found.push({ table, alias: cleanAlias });
  };
  for (const match of statement.matchAll(head)) {
    add(match[1], match[2]);
    if (match[3]) for (const more of match[3].matchAll(tail)) add(more[1], more[2]);
  }
  return found;
}

function resolveTable(info: SqlSchemaInfo, name: string, schema?: string): SqlSchemaTable | undefined {
  const lower = name.toLowerCase();
  const candidates = info.tables.filter((t) => t.name.toLowerCase() === lower && (!schema || t.schema.toLowerCase() === schema.toLowerCase()));
  return candidates.find((t) => t.schema === info.defaultSchema) ?? candidates[0];
}

/** The last context keyword before `position` in the statement (e.g. FROM, WHERE). */
function contextKeyword(statementBefore: string): string | undefined {
  const words = statementBefore
    .replace(/'(?:[^']|'')*'/g, ' ')
    .match(/[A-Za-z_][\w$]*/g);
  if (!words) return undefined;
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i].toUpperCase();
    if (TABLE_CONTEXT.has(word) || COLUMN_CONTEXT.has(word)) return word;
    if (['VALUES', 'LIMIT', 'OFFSET'].includes(word)) return word;
  }
  return undefined;
}

/** 0 = prefix match, 1 = match at a word part (after `_`), 2 = substring, -1 = no match. */
function matchQuality(label: string, typed: string): number {
  if (!typed) return 0;
  const l = label.toLowerCase();
  const t = typed.toLowerCase();
  if (l.startsWith(t)) return 0;
  if (l.split(/[_\s.]/).some((part) => part.startsWith(t))) return 1;
  return l.includes(t) ? 2 : -1;
}

const MAX_ITEMS = 60;

/**
 * Computes suggestions for the word at the caret. Returns `null` when nothing should be shown
 * (inside a string or comment, or no word typed and `explicit` is false).
 */
export function completeSql(text: string, cursor: number, info: SqlSchemaInfo, explicit = false): SqlCompletionResult | null {
  const { start, end } = statementBounds(text, cursor);
  const statementBefore = text.slice(start, cursor);
  if (inStringOrComment(statementBefore)) return null;

  const wordBefore = /[\w$]*$/.exec(statementBefore)?.[0] ?? '';
  const wordAfter = /^[\w$]*/.exec(text.slice(cursor))?.[0] ?? '';
  const from = cursor - wordBefore.length;
  const to = cursor + wordAfter.length;
  const beforeWord = statementBefore.slice(0, statementBefore.length - wordBefore.length);
  const qualifier = new RegExp(`(${NAME})\\s*\\.\\s*$`).exec(beforeWord)?.[1];

  if (!qualifier && !wordBefore && !explicit) return null;
  if (/^\d/.test(wordBefore)) return null; // a number

  const statement = text.slice(start, end);
  const used = tablesInStatement(statement, info);
  const missing = new Map<string, SqlSchemaTable>();
  const columnsOf = (table: SqlSchemaTable) => {
    const cols = info.columns[tableKey(table.schema, table.name)];
    if (!cols) missing.set(tableKey(table.schema, table.name), table);
    return cols ?? [];
  };

  const lowerCase = wordBefore.length > 0 && wordBefore === wordBefore.toLowerCase() && /[a-z]/.test(wordBefore);
  const caseWord = (word: string) => (lowerCase ? word.toLowerCase() : word);
  const candidates: (SqlCompletionItem & { rank: number })[] = [];
  const push = (item: SqlCompletionItem, rank: number) => candidates.push({ ...item, rank });

  if (qualifier) {
    /* name. → columns of a table / alias, or tables of a schema */
    const q = unquote(qualifier);
    const byAlias = used.find((u) => u.alias?.toLowerCase() === q.toLowerCase())?.table;
    const table = byAlias ?? resolveTable(info, q);
    if (table) {
      for (const col of columnsOf(table)) push({ label: col.name, kind: 'column', insertText: quoteIdentifier(col.name, info.dialect), detail: col.type }, 0);
    }
    const schema = info.schemas.find((s) => s.toLowerCase() === q.toLowerCase());
    if (schema) {
      for (const t of info.tables.filter((x) => x.schema === schema)) {
        push({ label: t.name, kind: t.type, insertText: quoteIdentifier(t.name, info.dialect), detail: t.type }, 1);
      }
    }
  } else {
    const context = contextKeyword(statementBefore);
    const wantsTable = context !== undefined && TABLE_CONTEXT.has(context);
    const wantsColumn = context !== undefined && COLUMN_CONTEXT.has(context);
    const rank = { table: wantsTable ? 0 : wantsColumn ? 3 : 1, column: wantsColumn ? 0 : 3, keyword: wantsTable || wantsColumn ? 2 : 0, function: wantsColumn ? 1 : 2 };

    for (const t of info.tables) {
      const qualified = t.schema !== info.defaultSchema && info.dialect !== 'sqlite';
      const insertText = qualified ? `${quoteIdentifier(t.schema, info.dialect)}.${quoteIdentifier(t.name, info.dialect)}` : quoteIdentifier(t.name, info.dialect);
      push({ label: t.name, kind: t.type, insertText, detail: qualified ? t.schema : t.type }, rank.table);
    }
    if (!wantsTable) {
      const seen = new Set<string>();
      for (const { table } of used) {
        for (const col of columnsOf(table)) {
          if (seen.has(col.name.toLowerCase())) continue;
          seen.add(col.name.toLowerCase());
          push({ label: col.name, kind: 'column', insertText: quoteIdentifier(col.name, info.dialect), detail: `${table.name} · ${col.type}` }, rank.column);
        }
      }
      for (const fn of [...FUNCTIONS, ...DIALECT_FUNCTIONS[info.dialect]]) {
        push({ label: `${fn}()`, kind: 'function', insertText: `${caseWord(fn)}()`, caretOffset: 1 }, rank.function);
      }
    }
    for (const keyword of [...KEYWORDS, ...DIALECT_KEYWORDS[info.dialect]]) {
      push({ label: keyword, kind: 'keyword', insertText: caseWord(keyword) }, rank.keyword);
    }
    if (wantsTable && info.dialect !== 'sqlite') {
      for (const s of info.schemas) if (s !== info.defaultSchema) push({ label: s, kind: 'schema', insertText: quoteIdentifier(s, info.dialect), detail: 'schema' }, 1);
    }
  }

  const typed = wordBefore.toLowerCase();
  const bare = (label: string) => label.replace(/\(\)$/, '');
  // A word that is already complete (a known keyword, table, column...) gets no popup, so Enter
  // after it inserts a new line instead of picking some longer name.
  if (typed && !explicit && candidates.some((c) => bare(c.label).toLowerCase() === typed)) {
    return { from, to, items: [], missingColumns: [...missing.values()] };
  }
  // While typing only names that start with the word are offered (predictable Enter / Tab);
  // Ctrl+Space also shows matches on word parts and inside names.
  const maxQuality = explicit ? 2 : 0;
  const items = candidates
    .map((item) => ({ item, quality: matchQuality(bare(item.label), wordBefore) }))
    .filter(({ item, quality }) => quality >= 0 && quality <= maxQuality && bare(item.label).toLowerCase() !== typed)
    .sort((a, b) => a.quality - b.quality || a.item.rank - b.item.rank || a.item.label.localeCompare(b.item.label))
    .slice(0, MAX_ITEMS)
    .map(({ item }) => {
      const { rank: _rank, ...rest } = item;
      return rest;
    });

  return { from, to, items, missingColumns: [...missing.values()] };
}
