import type { SchemaMigration } from './types.js';

export const chapterRequestsMigration: SchemaMigration = {
  version: 2,
  name: 'chapter-requests',
  sql: `CREATE TABLE textbook_chapter_requests (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chapter_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES document_imports(id),
    input_version TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('prepared', 'pending', 'settled', 'committed', 'abandoned')),
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(document_id, chapter_id)
  )`,
};
