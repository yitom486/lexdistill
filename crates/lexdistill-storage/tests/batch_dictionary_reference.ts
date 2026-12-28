import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { lookupPitchEntries } from '../../../packages/storage-sqlite/src/seeds/pitch-seed.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const userId = 'student_web_01';
const old = '2026-01-01T00:00:00.000Z';
db.run(`INSERT INTO local_dictionary_entries(id,language,headword,reading,meanings_json,source_label,license_note,created_at)
  VALUES ('eat','ja','食べる','たべる','["吃"]','test','test',?)`, [old]);
db.run(`INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
  VALUES ('v',?,'ja','食べる','たべる','吃',?),('other','other','ja','水','','水',?)`, [userId,old,old]);
for (const [i, query] of ['食べた', '食べる', ' 紙 ', '紙', '既存'].entries()) {
  db.run(`INSERT INTO dictionary_search_history(id,user_id,language,query,top_entry_id,created_at)
    VALUES (?,?,'ja',?,?,?)`, [String(i),userId,query,i<2?'eat':null,old.replace('01T', '0'+(i+1)+'T')]);
}
await repo.recordDictionarySearch(userId, 'en', 'eat', 1, 'eat');
await repo.recordDictionarySearch(userId, 'ko', '안녕', 0);
await repo.recordDictionarySearch('other', 'ja', '他人', 0);
assert((await repo.recordTermExposure({userId,language:'ja',headword:'既存',source:'reading'})).ok);
const cards = [
  {id:'v1', type:'VOCABULARY' as const, front:'食べる', back:'吃', tags:['生词'], sourceEntryId:'eat',
    vocabularyId:'v', phonetic:'たべる', partOfSpeech:'动词', examples:[{text:'ご飯を食べる。',translation:'吃饭。'}]},
  {id:'s1', type:'SENTENCE' as const, front:'今日は。', back:'你好。', tags:[], examples:[]},
  {id:'g1', type:'GRAMMAR' as const, front:'ので', back:'因为', tags:[], examples:[]},
  {id:'c1', type:'CONFUSION_PAIR' as const, front:'紙・神', back:'同音', tags:[], examples:[]},
];
assert((await repo.saveCard({id:'s1',type:'SENTENCE',front:'今日は。',back:'旧',tags:[],userId,language:'ja',studiedAt:old})).ok);
db.run("UPDATE flashcards SET fsrs=json_set(fsrs,'$.reps',7,'$.state','REVIEW','$.lastReviewedAt',?) WHERE id='s1'", [old]);
db.run('VACUUM INTO ?', [path]);
const rows = [];
for (const card of cards) {
  const saved = await repo.saveCard({...card, userId, language:'ja'});
  if (!saved.ok) throw saved.error;
  rows.push(db.query(`SELECT id,type,front,back,phonetic,tags,part_of_speech,examples_json,source_entry_id,
    vocabulary_id,studied_at,json_extract(fsrs,'$.reps') AS reps,json_extract(fsrs,'$.state') AS state FROM flashcards WHERE id=?`).get(card.id));
}
const terms = [];
for (const language of ['ja','en','ko']) {
  const result = await repo.backfillEncounteredTermsFromHistory(userId,language);
  if (!result.ok) throw result.error;
  const list = await repo.listEncounteredTerms(userId,language,100);
  if (!list.ok) throw list.error;
  terms.push({ ...result.value, language, userId, list:list.value });
}
const pitch = ['', '   ', ' AME ', 'あめ', '雨', 'RAIN', '桥', 'no-such-word'].map(query =>
  ({ query, pitchEntries: lookupPitchEntries(query) }));
db.close();
await Bun.write(output, JSON.stringify({ cards, rows, terms, pitch }));
