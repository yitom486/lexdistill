import type { SchemaMigration } from './types.js';

const statements = [
  `CREATE TABLE reading_materials (
    id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=64),
    user_id TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('en','ja','ko')),
    source_key TEXT NOT NULL CHECK(length(source_key)=64),
    material_key TEXT NOT NULL CHECK(length(material_key)=64),
    revision INTEGER NOT NULL CHECK(revision>0),
    label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 180),
    url TEXT, rights TEXT NOT NULL CHECK(rights IN ('original','authorized','open')),
    category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 50),
    body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 1048576),
    created_at TEXT NOT NULL,
    UNIQUE(user_id,language,source_key,revision)
  )`,
  'CREATE INDEX reading_material_exposure ON reading_materials(user_id,language,material_key,created_at)',
];

export const readingMaterialsMigration: SchemaMigration = {
  version: 11, name: 'reading-materials', statements, sql: statements.join(';\n'),
};
