import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2) as [string, string];
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const user = 'student_web_01';
const stamp = '2026-01-01T00:00:00.000Z';
const schedule = JSON.stringify({ state: 'REVIEW', stability: 9, difficulty: 3, reps: 7,
  lapses: 1, dueAt: '2027-01-01T00:00:00.000Z', lastReviewedAt: stamp });
for (const [id, lang, word, reading, roman] of [
  ['one', 'en', ' orchard ', null, null], ['two', 'en', 'orchard', null, null],
  ['same', 'ko', 'orchard', null, null], ['jp', 'ja', '生', 'せい', 'sei'],
  ['other', 'ja', '生', 'なま', 'nama'], ['roman', 'ko', '물', null, 'mul'],
  ['old', 'en', 'seedling', null, null], ['ambiguous', 'en', 'tree', null, null],
  ['edited', 'ja', '森', 'もり', null], ['book', 'en', 'fruit', null, null],
  ['bad', 'en', 'bad', null, null], ['fail', 'en', 'grove', null, null],
] as const) {
  db.run(`INSERT INTO local_dictionary_entries
    (id,language,headword,reading,romanization,meanings_json,part_of_speech,source_label,license_note,created_at)
    VALUES (?,?,?,?,?,?,'noun','Test','CC0',?)`,
    [id, lang, word, reading, roman, id === 'bad' ? '{' : JSON.stringify([id, '释义']), stamp]);
}
db.run("INSERT INTO global_vocabulary (id,user_id,language,word,meaning,created_at) VALUES ('v',?,'en','fruit','原释义',?)", [user, stamp]);
for (const [id, lang, front, source, vocabulary] of [
  ['legacy','en','seedling',null,null], ['a','en','tree',null,null], ['b','en','tree',null,null],
  ['custom','ja','已编辑','edited',null], ['textbook','en','课本词',null,'v'],
] as const) {
  db.run(`INSERT INTO flashcards (id,user_id,language,type,front,back,source_entry_id,vocabulary_id,tags,fsrs,studied_at)
    VALUES (?,?,?,'VOCABULARY',?,'保留背面',?,?,'["原标签"]',?,?)`, [id,user,lang,front,source,vocabulary,schedule,stamp]);
}
db.run(`INSERT INTO term_examples (id,language,term_key,headword,sentence,translation,created_at)
  VALUES ('a','ja',?,'生','例文','翻译',?), ('b','ja',?,'生','第二句','',?)`,
  ['生\u0001せい',stamp,'生\u0001せい',stamp]);
assert.ok((await repo.recordTermExposure({ userId:user, language:'ja', headword:'生', reading:'せい', source:'lookup' })).ok);
db.run('VACUUM INTO ?', [path]);
const steps = [];
const actions = ['one', 'one', 'two', 'same', 'jp', 'other', 'roman', 'old', 'ambiguous', 'edited', 'book'];
for (const [owner, id] of [...actions.map(id => [user, id] as const), ['second', 'one'] as const]) {
  const result = await repo.collectDictionaryEntry(owner, id);
  if (!result.ok) throw result.error;
  const { card, created } = result.value;
  const term = db.query(`SELECT term_key,status,exposure_count,lookup_count,read_count
    FROM encountered_terms WHERE user_id=? AND flashcard_id=?`).get(owner,card.id);
  assert.ok(term && card.vocabularyId);
  steps.push({ id, owner, created, card, term });
}
assert.deepEqual(steps.map(s => s.created), [true,false,false,true,true,true,true,false,true,false,false,true]);
await Bun.write(output,JSON.stringify(steps));
db.close();
