import type { SchemaMigration } from './types.js';

// Local exercises still follow document deletion. RSS exercises keep only the
// verified sentence and its attribution, without creating a library document.
const columns = 'id,user_id,language,thread_id,document_id,source_ref,quote,answer,target_key,material_key,issued_at,answered_at,matches_original,changed_material';
const statements = [
  `CREATE TABLE coach_practice_next (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('ja','en','ko')),
    thread_id TEXT NOT NULL, document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL, quote TEXT NOT NULL, answer TEXT NOT NULL,
    target_key TEXT NOT NULL, material_key TEXT NOT NULL,
    issued_at INTEGER NOT NULL, answered_at INTEGER, matches_original INTEGER,
    changed_material INTEGER NOT NULL CHECK(changed_material IN (0,1)),
    news_title TEXT, choices_json TEXT,
    CHECK ((document_id IS NOT NULL AND news_title IS NULL) OR
      (document_id IS NULL AND news_title IS NOT NULL AND length(news_title)>0)),
    CHECK ((answered_at IS NULL AND matches_original IS NULL) OR
      (answered_at IS NOT NULL AND answered_at >= issued_at AND matches_original IS NOT NULL AND matches_original IN (0,1)))
  )`,
  `INSERT INTO coach_practice_next (${columns}) SELECT ${columns} FROM coach_cloze`,
  'DROP TABLE coach_cloze',
  'ALTER TABLE coach_practice_next RENAME TO coach_cloze',
  'CREATE UNIQUE INDEX coach_cloze_open ON coach_cloze(user_id, language, thread_id) WHERE answered_at IS NULL',
  'CREATE INDEX coach_cloze_target ON coach_cloze(user_id, language, thread_id, target_key, id)',
  'CREATE INDEX coach_cloze_document ON coach_cloze(document_id)',
];

export const coachPracticeMigration: SchemaMigration = {
  version: 15, name: 'coach-practice', statements, sql: statements.join(';\n'),
};
