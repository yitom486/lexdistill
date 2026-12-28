import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
const result = await repo.proposeCardDrafts([
  { userId: user, language: 'en', headword: 'orchard', meanings: ['果园'], source: 'import', sourceRef: 'book/a' },
  { userId: user, language: 'en', headword: 'Take a seat.', meanings: ['请坐。'], source: 'agent', kind: 'sentence' },
  { userId: user, language: 'ja', headword: '生', reading: 'せい', meanings: ['生命'], source: 'ai-enrich', sourceRef: 'lesson/1' },
  { userId: user, language: 'ja', headword: '生', reading: 'なま', meanings: ['生食'], source: 'import', sourceRef: 'lesson/2' },
  { userId: 'other', language: 'en', headword: 'private', meanings: ['私人'], source: 'agent' },
]);
if (!result.ok) throw result.error;
assert.equal(result.value.length, 5);
const edited = await repo.updateCardDraft(user, result.value[0]!.id, { partOfSpeech: 'noun', meanings: ['果园','果树园'] });
assert.ok(edited.ok);
db.run("UPDATE card_drafts SET updated_at='2026-01-01T00:00:00.000Z' WHERE language='ja'");
db.run("UPDATE card_drafts SET card_type=NULL WHERE kind='sentence'");
db.run("UPDATE card_drafts SET edited_fields_json=? WHERE reading='なま'", [JSON.stringify([1,'reading'])]);
const insert = db.query(`INSERT INTO card_drafts
  (id,user_id,language,term_key,headword,meanings_json,source,status,created_at,updated_at)
  VALUES (?,?,'ko',?,?,'["水"]','import',?,'2026-01-01T00:00:00.000Z',?)`);
for (let i = 0; i < 52; i++) {
  const id = 'ko-' + i;
  insert.run(id,user,id,'물' + i,'pending',i === 0 ? '2026-02-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z');
}
for (const status of ['accepted','dismissed']) insert.run(status,user,status,status,status,'2026-03-01T00:00:00.000Z');
const reports: unknown[] = [];
for (const [owner,language] of [[user,'en'],[user,'ko'],[user,'ja'],['other','en'],['other','ko']] as const) {
  const list = await repo.listCardDrafts(owner,language);
  if (!list.ok) throw list.error;
  const drafts = list.value;
  if (language === 'ko' && owner === user) {
    assert.equal(drafts.length,50);
    assert.deepEqual(drafts.slice(0,2).map(d => d.id),['ko-0','ko-51']);
  } else if (language === 'ja') {
    assert.deepEqual(drafts.map(d => d.reading), ['なま','せい']);
  } else assert.equal(drafts.length, owner === user ? 2 : language === 'en' ? 1 : 0);
  reports.push({ userId: owner, language, drafts });
}
db.close();
await Bun.write(output, JSON.stringify(reports));
