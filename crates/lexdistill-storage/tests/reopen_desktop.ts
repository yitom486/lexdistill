import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { initSchema } from '../../../packages/storage-sqlite/src/ddl.ts';

// Compare before the normal app can recreate any missing tables or indexes.
const reference = new Database(':memory:');
initSchema(reference);
const native = new Database(process.argv[2]!, { readonly: true });
for (const query of [
  "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
  'SELECT version, name FROM schema_migrations ORDER BY version',
]) {
  assert.deepEqual(native.query(query).all(), reference.query(query).all());
}
native.close();
reference.close();

const repo = new DrizzleLearnerRepository(process.argv[2]!);
const db = repo.getRawDb();
assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), []);
assert.deepEqual(db.query('PRAGMA integrity_check').get(), { integrity_check: 'ok' });
const cards: Record<string, unknown> = {};
for (const language of ['en', 'ja']) {
  const rows = await repo.getDueCards('student_web_01', 500, { language });
  if (!rows.ok) throw rows.error;
  cards[language] = rows.value;
}
assert.deepEqual(db.query("SELECT cards_reviewed_count FROM study_activity_logs WHERE user_id='student_web_01' AND language='en'").get(),
  { cards_reviewed_count: 1 });
db.close();
assert.deepEqual(await Bun.file(process.argv[3]!).json(), cards);
