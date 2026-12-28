import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const user = 'student_web_01';
const stamp = '2026-01-01T00:00:00.000Z';
const schedule = JSON.stringify({ state: 'REVIEW', stability: 9, difficulty: 3, reps: 7,
  lapses: 1, dueAt: '2027-01-01T00:00:00.000Z', lastReviewedAt: stamp });
for (const [id, lang, word, reading] of [
  ['raw','ja','生','なま'], ['life','ja','生','せい'], ['water','en','water',''],
  ['mul','ko','물',''], ['other','ja','生','なま'], ['new','en','apple',''],
  ['legacy','en','tree',''], ['bad','en','sun',''], ['wrong','en','moon',''],
] as const) {
  db.run(`INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
    VALUES (?,?,?,?,?,'全局释义',?)`, [id,id === 'other' ? 'other' : user,lang,word,reading,stamp]);
}
for (const [id, lang, owner] of [['book','ja',user], ['english','en',user], ['foreign','ja','other']] as const) {
  db.run(`INSERT INTO documents(id,user_id,language,title,content,source_kind,created_at,updated_at)
    VALUES (?,?,?,?,'','TEXTBOOK',?,?)`, [id,owner,lang,id,stamp,stamp]);
  for (const chapter of ['a','b']) {
    db.run(`INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning,part_of_speech,examples_json)
      VALUES (?,?,?,1,'raw',?,'名词',?)`, [id + chapter,id,chapter,chapter === 'a' ? '生食' : '未经加工',
      JSON.stringify([{ text: chapter === 'a' ? '生魚' : '生野菜', translation: chapter === 'a' ? '生鱼' : '生蔬菜' }])]);
  }
}
for (const [id, lang, front, reading, vocab] of [
  ['old','ja','生','せい',null], ['a','en','water',null,null], ['b','en','water',null,null],
  ['custom','ko','已编辑',null,'mul'], ['tree','en','tree',null,null], ['bad','en','sun',null,null],
  ['mismatch','ko','moon',null,'wrong'],
] as const) {
  db.run(`INSERT INTO flashcards(id,user_id,language,type,front,back,phonetic,vocabulary_id,tags,fsrs,studied_at)
    VALUES (?,?,?,'VOCABULARY',?,'保留背面',?,?,'["原标签"]',?,?)`,
    [id,user,lang,front,reading,vocab,id === 'bad' ? '{}' : schedule,stamp]);
}
db.run('VACUUM INTO ?', [path]);
const steps = [];
for (const [vocabularyId, scope] of [
  ['raw',{ documentId: 'book', chapterId: 'b' }], ['raw',{ documentId: 'book', chapterId: 'a' }],
  ['life',{}], ['water',{}], ['mul',{}], ['other',{}],
] as const) {
  const owner = vocabularyId === 'other' ? 'other' : user;
  const result = await repo.collectGlobalVocabulary(owner, vocabularyId, scope);
  if (!result.ok) throw result.error;
  steps.push({ owner, request: { vocabularyId, scope, language: result.value.card.language }, ...result.value });
}
assert.deepEqual(steps.map(s => s.created), [true,false,false,true,false,true]);
assert.equal(steps[0]?.card.back, '未经加工');
assert.equal(steps[2]?.card.fsrs.reps, 7);
await Bun.write(output, JSON.stringify(steps));
db.close();
