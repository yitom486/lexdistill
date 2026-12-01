import type { SchemaMigration } from './types.js';

export type { SchemaMigration };

/**
 * Schema migration catalog (`SCHEMA_MIGRATIONS`).
 *
 * `version = 1` (`v1-clean-baseline`) represents the collapsed clean v1 baseline
 * created directly by `initSchema()` in `ddl.ts`. Forward-only schema upgrades
 * added after v1 start cleanly at `v002` (`version = 2`).
 */
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [];
