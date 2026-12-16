import type { SchemaMigration } from './types.js';

export const examAttemptsMigration: SchemaMigration = {
  version: 6, name: 'exam-attempts',
  sql: `CREATE TABLE exam_attempts (
    user_id TEXT NOT NULL,
    goal TEXT NOT NULL,
    item_id TEXT NOT NULL,
    round INTEGER NOT NULL CHECK(round > 0),
    receipt_json TEXT NOT NULL,
    PRIMARY KEY (user_id, goal, item_id, round)
  )`,
};
