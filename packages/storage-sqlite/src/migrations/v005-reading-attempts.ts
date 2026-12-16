import type { SchemaMigration } from './types.js';

export const readingAttemptsMigration: SchemaMigration = {
  version: 5, name: 'reading-attempts',
  sql: `CREATE TABLE reading_attempts (
    user_id TEXT NOT NULL,
    set_id TEXT NOT NULL,
    round INTEGER NOT NULL CHECK(round > 0),
    receipt_json TEXT NOT NULL,
    review_json TEXT,
    PRIMARY KEY (user_id, set_id, round)
  )`,
};
