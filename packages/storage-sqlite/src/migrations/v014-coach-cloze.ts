import type { SchemaMigration } from './types.js';

// Dialogue practice stays separate from assessment attempts, skill metrics and FSRS.
const statements = [
  `CREATE TABLE coach_cloze (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('ja','en','ko')),
    thread_id TEXT NOT NULL, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL, quote TEXT NOT NULL, answer TEXT NOT NULL,
    target_key TEXT NOT NULL, material_key TEXT NOT NULL,
    issued_at INTEGER NOT NULL, answered_at INTEGER, matches_original INTEGER,
    changed_material INTEGER NOT NULL CHECK(changed_material IN (0,1)),
    CHECK ((answered_at IS NULL AND matches_original IS NULL) OR
      (answered_at IS NOT NULL AND answered_at >= issued_at AND matches_original IS NOT NULL AND matches_original IN (0,1)))
  )`,
  `CREATE UNIQUE INDEX coach_cloze_open ON coach_cloze(user_id, language, thread_id) WHERE answered_at IS NULL`,
  'CREATE INDEX coach_cloze_target ON coach_cloze(user_id, language, thread_id, target_key, id)',
  'CREATE INDEX coach_cloze_document ON coach_cloze(document_id)',
];

export const coachClozeMigration: SchemaMigration = {
  version: 14, name: 'coach-cloze', statements, sql: statements.join(';\n'),
};
