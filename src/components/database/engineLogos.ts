import type { DatabaseType } from '@/shared/types';

/**
 * Optional logo images for the database engines.
 *
 * Any `postgres`, `mysql` or `sqlite` image (.svg, .png or .webp) placed in `src/assets/engines/`
 * is bundled by webpack and used by `EngineIcon` instead of the monogram badge. The folder
 * ships without images; see the README inside it.
 */
const files = require.context('../../assets/engines', false, /\.(svg|png|webp)$/i);

export const ENGINE_LOGOS: Partial<Record<DatabaseType, string>> = {};

for (const key of files.keys()) {
  const name = key.replace(/^\.\//, '').replace(/\.[^.]+$/, '').toLowerCase();
  if (name !== 'postgres' && name !== 'mysql' && name !== 'sqlite') continue;
  const asset = files(key);
  ENGINE_LOGOS[name] = typeof asset === 'string' ? asset : asset.default;
}
