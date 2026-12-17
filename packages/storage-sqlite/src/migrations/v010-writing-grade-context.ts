import type { SchemaMigration } from './types.js';

// Legacy receipts have no verified date, language or model. Keep those grades
// recoverable without assigning them to an invented skill or study day.
const statements = [
  `CREATE TABLE writing_grade_context (
    user_id TEXT NOT NULL, request_id TEXT NOT NULL,
    language TEXT NOT NULL CHECK(language IN ('en','ja','ko')),
    skill_id TEXT NOT NULL CHECK(length(trim(skill_id)) BETWEEN 1 AND 256),
    graded_at TEXT NOT NULL,
    model_id TEXT NOT NULL CHECK(length(trim(model_id)) BETWEEN 1 AND 128),
    rubric_version TEXT NOT NULL CHECK(length(rubric_version)>0),
    integrity_hash TEXT NOT NULL CHECK(length(integrity_hash)=64),
    PRIMARY KEY(user_id,request_id),
    FOREIGN KEY(user_id,request_id) REFERENCES writing_receipts(user_id,request_id) ON DELETE CASCADE
  )`,
  'CREATE INDEX writing_grade_history ON writing_grade_context(user_id,language,graded_at)',
];

export const writingGradeContextMigration: SchemaMigration = {
  version: 10, name: 'writing-grade-context', statements, sql: statements.join(';\n'),
};
