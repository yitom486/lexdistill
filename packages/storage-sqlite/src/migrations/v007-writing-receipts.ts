import type { SchemaMigration } from './types.js';

export const writingReceiptsMigration: SchemaMigration = {
  version: 7, name: 'writing-receipts',
  sql: `CREATE TABLE writing_receipts (
    user_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    grade_json TEXT,
    completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
    CHECK(completed = 0 OR grade_json IS NOT NULL),
    PRIMARY KEY (user_id, request_id)
  )`,
};
