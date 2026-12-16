import type { SchemaMigration } from './types.js';

export const dailyWarmupMigration: SchemaMigration = {
  version: 4, name: 'daily-warmup',
  sql: 'ALTER TABLE daily_study_plans ADD COLUMN warmup_json TEXT',
};
