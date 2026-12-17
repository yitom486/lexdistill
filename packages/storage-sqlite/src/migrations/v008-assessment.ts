import type { SchemaMigration } from './types.js';

// The historical generation_* and bank_* tables remain owned by the agent runner.
// Every reference below is constrained by both learner and language.
const statements = [
  `CREATE TABLE assessment_versions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('en','ja','ko')),
    item_key TEXT NOT NULL, material_key TEXT NOT NULL, skill_id TEXT NOT NULL,
    content_json TEXT NOT NULL CHECK(json_valid(content_json)),
    state TEXT NOT NULL CHECK(state IN ('approved','pending','excluded')),
    created_at TEXT NOT NULL, UNIQUE(id,user_id,language)
  )`,
  'CREATE INDEX assessment_stem ON assessment_versions(user_id,language,item_key)',
  'CREATE INDEX assessment_skill ON assessment_versions(user_id,language,skill_id,state)',
  `CREATE TABLE assessment_origins (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, language TEXT NOT NULL, source_key TEXT NOT NULL,
    external_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=1), version_id TEXT NOT NULL,
    provenance_json TEXT NOT NULL CHECK(json_valid(provenance_json)), created_at TEXT NOT NULL,
    UNIQUE(user_id,language,source_key,external_id,revision), UNIQUE(id,user_id,language),
    FOREIGN KEY(version_id,user_id,language) REFERENCES assessment_versions(id,user_id,language)
  )`,
  'CREATE INDEX assessment_source ON assessment_origins(user_id,language,version_id)',
  `CREATE TABLE assessment_papers (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('en','ja','ko')),
    request_id TEXT NOT NULL, request_json TEXT NOT NULL CHECK(json_valid(request_json)),
    mode TEXT NOT NULL CHECK(mode IN ('check','practice','exam')),
    opened_at TEXT NOT NULL, scorer TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
    draft_json TEXT CHECK(draft_json IS NULL OR json_valid(draft_json)),
    submission_json TEXT CHECK(submission_json IS NULL OR json_valid(submission_json)), submitted_at TEXT,
    CHECK((submitted_at IS NULL AND submission_json IS NULL) OR
      (submitted_at IS NOT NULL AND submission_json IS NOT NULL AND draft_json IS NULL)),
    UNIQUE(user_id,language,request_id), UNIQUE(id,user_id,language)
  )`,
  'CREATE INDEX assessment_opened ON assessment_papers(user_id,language,opened_at)',
  `CREATE TABLE assessment_paper_items (
    paper_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal>=0), user_id TEXT NOT NULL,
    language TEXT NOT NULL, origin_id TEXT NOT NULL, PRIMARY KEY(paper_id,ordinal), UNIQUE(paper_id,origin_id),
    FOREIGN KEY(paper_id,user_id,language) REFERENCES assessment_papers(id,user_id,language),
    FOREIGN KEY(origin_id,user_id,language) REFERENCES assessment_origins(id,user_id,language)
  )`,
];

export const assessmentMigration: SchemaMigration = {
  version: 8, name: 'assessment', statements, sql: statements.join(';\n'),
};
