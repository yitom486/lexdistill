import type { SchemaMigration } from './types.js';

// Existing model-proposed answers and immutable practice snapshots stay unchanged.
const sql = 'ALTER TABLE textbook_exercise_items ADD COLUMN printed_key_json TEXT CHECK (printed_key_json IS NULL OR json_valid(printed_key_json))';
export const printedKeyMigration: SchemaMigration = {
  version: 13, name: 'textbook-printed-key', sql, statements: [sql],
};
