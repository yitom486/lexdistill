import type { SchemaMigration } from './types.js';

// Only keep the request identity and a digest. Answers belong in their learning records.
export const coachProgressReceiptsMigration: SchemaMigration = {
  version: 17, name: 'coach-progress-receipts',
  sql: `CREATE TABLE coach_progress_receipts (
    user_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    event_hash TEXT NOT NULL CHECK(length(event_hash)=64),
    created_at TEXT NOT NULL,
    PRIMARY KEY(user_id, request_id)
  ) WITHOUT ROWID`,
};
