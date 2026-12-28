import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const userId = 'student_web_01';
const word = { language: 'en', headword: ' orchard ', meanings: [' 果园 ', ''], source: 'import', sourceRef: ' book/1 ' } as const;
const proposals = [
  { ...word, meanings: [...word.meanings] },
  { language: 'ja', headword: '生', reading: 'なま', meanings: ['生食'], source: 'agent' as const },
  { language: 'ja', headword: '生', reading: 'せい', meanings: ['生命'], source: 'ai-enrich' as const },
  { language: 'ko', headword: '앉으세요.', meanings: ['请坐。'], kind: 'sentence' as const, source: 'import' as const },
  { language: 'en', headword: 'tree', meanings: ['树'], source: 'agent' as const, sourceRef: 'book/1' },
  { language: 'en', headword: 'apple', meanings: ['苹果'], source: 'agent' as const },
  { language: 'en', headword: 'water', meanings: ['水'], source: 'import' as const },
  { language: 'en', headword: 'run', meanings: ['跑'], source: 'import' as const, cardType: 'GRAMMAR' as const },
];
const old = '2026-01-01T00:00:00.000Z';
const fsrs = JSON.stringify({ state: 'REVIEW', stability: 9, difficulty: 3, reps: 7, lapses: 1, dueAt: old, lastReviewedAt: old });
db.run(`INSERT INTO flashcards(id,user_id,language,type,front,back,phonetic,tags,fsrs,studied_at)
  VALUES ('legacy',?,'ja','VOCABULARY','生','旧释义','なま','["原标签"]',?,?)`, [userId,fsrs,old]);
const result = await repo.proposeCardDrafts(proposals.map(p => ({ ...p, userId })));
if (!result.ok) throw result.error;
assert.equal(result.value.length,proposals.length);
db.run('VACUUM INTO ?', [path]);
const steps = [];
for (const [index, patch] of [
  [0, { headword: 'garden', meanings: ['花园', '园林'], partOfSpeech: 'noun' }],
  [0, { reading: ' garden ', meanings: ['花园'] }],
  [3, { headword: '앉으세요. '.repeat(32).trim() }],
] as [number, Parameters<typeof repo.updateCardDraft>[2]][]) {
  const edited = await repo.updateCardDraft(userId,result.value[index]!.id, patch);
  if (!edited.ok) throw edited.error;
  steps.push({ index, action: 'edit', patch, expected: edited.value });
}
for (const index of [0,1,3,7]) {
  const saved = await repo.acceptCardDraft(userId,result.value[index]!.id);
  if (!saved.ok) throw saved.error;
  const id = saved.value.cardId;
  const card = db.query(`SELECT language,type,front,back,phonetic,part_of_speech,tags, vocabulary_id IS NOT NULL AS linked,
    studied_at IS NOT NULL AS studied, json_extract(fsrs,'$.reps') AS reps FROM flashcards WHERE id=?`).get(id);
  const term = db.query(`SELECT t.term_key,status,exposure_count,read_count,o.source FROM encountered_terms t
    JOIN term_occurrences o USING(user_id,language,term_key) WHERE t.flashcard_id=?`).get(id);
  steps.push({ index, action: 'accept', expected: saved.value.draft, card, term });
}
const dismissed = await repo.dismissCardDraft(userId,result.value[2]!.id);
if (!dismissed.ok) throw dismissed.error;
steps.push({ index: 2, action: 'dismiss', expected: dismissed.value });
db.close();
await Bun.write(output, JSON.stringify({ proposals, initial: result.value, steps }));
