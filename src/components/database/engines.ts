import type { DatabaseType } from '@/shared/types';

/** Display metadata for each supported database engine. */
export interface EngineInfo {
  type: DatabaseType;
  label: string;
  /** Two-letter monogram shown in the engine icon. */
  short: string;
  defaultPort?: number;
  /** Brand-ish color used for the engine badge. */
  color: string;
  /** Column types suggested in the structure editor. */
  types: string[];
}

export const ENGINES: EngineInfo[] = [
  {
    type: 'postgres',
    label: 'PostgreSQL',
    short: 'PG',
    defaultPort: 5432,
    color: '#60a5fa',
    types: [
      'serial',
      'bigserial',
      'integer',
      'bigint',
      'smallint',
      'numeric(12,2)',
      'real',
      'double precision',
      'boolean',
      'text',
      'varchar(255)',
      'uuid',
      'date',
      'time',
      'timestamp',
      'timestamptz',
      'json',
      'jsonb',
      'bytea',
    ],
  },
  {
    type: 'mysql',
    label: 'MySQL / MariaDB',
    short: 'MY',
    defaultPort: 3306,
    color: '#fbbf24',
    types: [
      'INT',
      'INT AUTO_INCREMENT',
      'BIGINT',
      'BIGINT AUTO_INCREMENT',
      'TINYINT(1)',
      'DECIMAL(12,2)',
      'DOUBLE',
      'VARCHAR(255)',
      'CHAR(36)',
      'TEXT',
      'LONGTEXT',
      'DATE',
      'DATETIME',
      'TIMESTAMP',
      'JSON',
      'BLOB',
    ],
  },
  {
    type: 'sqlite',
    label: 'SQLite',
    short: 'SL',
    color: '#2dd4bf',
    types: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB', 'BOOLEAN', 'DATE', 'DATETIME'],
  },
];

export function engineInfo(type: DatabaseType): EngineInfo {
  return ENGINES.find((e) => e.type === type) ?? ENGINES[0];
}

/** Colors offered for tagging connections (e.g. red for production). */
export const CONNECTION_COLORS = ['#2dd4bf', '#3b82f6', '#a78bfa', '#f472b6', '#fbbf24', '#f87171', '#94a3b8'];

/** File filters for the SQLite open / save dialogs. */
export const SQLITE_FILTERS = [
  { name: 'SQLite database', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
  { name: 'All files', extensions: ['*'] },
];
