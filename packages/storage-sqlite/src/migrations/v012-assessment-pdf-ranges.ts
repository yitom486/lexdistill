import type { SchemaMigration } from './types.js';

// Lifecycle and result stay on the existing request. Never persist page images here.
const statements = [
  `CREATE TABLE assessment_pdf_ranges (
    user_id TEXT NOT NULL, language TEXT NOT NULL, request_id TEXT NOT NULL,
    digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
    first_page INTEGER NOT NULL CHECK(first_page BETWEEN 1 AND 99999),
    last_page INTEGER NOT NULL CHECK(last_page BETWEEN first_page AND min(first_page+2,99999)),
    PRIMARY KEY (user_id,language,request_id),
    FOREIGN KEY (user_id,language,request_id)
      REFERENCES assessment_model_requests(user_id,language,request_id)
  ) STRICT`,
  'CREATE INDEX assessment_pdf_file ON assessment_pdf_ranges(user_id,language,digest,first_page)',
];

export const assessmentPdfRangesMigration: SchemaMigration = {
  version: 12, name: 'assessment-pdf-ranges', statements, sql: statements.join(';\n'),
};
