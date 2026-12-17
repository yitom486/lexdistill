import type { SchemaMigration } from './types.js';

// Reserve a request before talking to an external model. No prompts, learner
// answers or assistant messages are written to the receipt.
const statements = [
  `CREATE TABLE assessment_model_requests (
    user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('en','ja','ko')),
    request_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('questions','coach')),
    request_hash TEXT NOT NULL, token TEXT NOT NULL,
    runtime_id TEXT NOT NULL, model_id TEXT NOT NULL, effort TEXT,
    status TEXT NOT NULL CHECK(status IN ('running','completed','failed','cancelled','unconfirmed')),
    started_at TEXT NOT NULL, finished_at TEXT,
    result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
    CHECK((status='running')=(finished_at IS NULL)),
    CHECK(result_json IS NULL OR (action='questions' AND status='completed')),
    PRIMARY KEY(user_id,language,request_id)
  )`,
  `CREATE UNIQUE INDEX assessment_model_active ON assessment_model_requests(user_id,language,action)
    WHERE status='running'`,
  `CREATE TABLE assessment_reviews (
    user_id TEXT NOT NULL, language TEXT NOT NULL, request_id TEXT NOT NULL,
    version_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('approve','reject','dispute','restore')),
    created_at TEXT NOT NULL,
    PRIMARY KEY(user_id,language,request_id),
    FOREIGN KEY(version_id,user_id,language) REFERENCES assessment_versions(id,user_id,language)
  )`,
  'CREATE INDEX assessment_review_history ON assessment_reviews(user_id,language,version_id)',
];

export const assessmentReviewMigration: SchemaMigration = {
  version: 9, name: 'assessment-review', statements, sql: statements.join(';\n'),
};
