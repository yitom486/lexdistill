import type { SchemaMigration } from './types.js';

export const alphabetPracticeReceiptsMigration: SchemaMigration = {
  version: 16, name: 'alphabet-practice-receipts',
  sql: `CREATE TABLE alphabet_practice_receipts (
    user_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    script_type TEXT NOT NULL,
    is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
    proficiency REAL NOT NULL CHECK (proficiency BETWEEN 0 AND 1),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, request_id)
  ) WITHOUT ROWID`,
};
