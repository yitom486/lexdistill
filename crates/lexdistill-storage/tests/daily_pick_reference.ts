import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { pickDailyWords } from '../../../apps/gateway/src/modules/dictionary/application/daily-pick.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const cases = [];
for (const [user, stable, filter] of [['student_web_01', 4, null], ['below', 3, ['N4']], ['empty', 0, []]] as const) {
  const jp = await repo.updateLearnerProfile(user, { targetLanguage: 'ja', learnerLevel: 'NOVICE',
    wordLevelFilter: filter ? [...filter] : null });
  if (!jp.ok) throw jp.error;
  const en = await repo.updateLearnerProfile(user, { targetLanguage: 'en', learnerLevel: 'ADVANCED' });
  if (!en.ok) throw en.error;
  if (user !== 'empty') for (let i = 0; i < 5; i++) {
    const id = user + i;
    db.run(`INSERT INTO global_vocabulary(id,user_id,language,word,meaning,jlpt_level,created_at)
      VALUES(?,?,'ja',?,'test','N5','2026-01-01')`, [id,user,id]);
    if (i < 4) db.run(`INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,vocabulary_id)
      VALUES(?,?,'ja','VOCABULARY',?,'test','[]',?,?)`, [id,user,id,JSON.stringify({stability: i < stable ? 21 : 20.99}),id]);
  }
  const save = await repo.collectDictionaryEntry(user, 'starter_en_water');
  if (!save.ok) throw save.error;
  assert.ok((await repo.markCardStudied(user, save.value.card.id)).ok);
  // All Korean words studied: the entire bank is eligible again.
  db.run(`INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,source_entry_id,studied_at)
    SELECT ?||id,?,'ko','VOCABULARY',headword,'test','[]','{}',id,'2026-01-01T00:00:00Z'
    FROM local_dictionary_entries WHERE id GLOB 'starter_ko_*'`, [user,user]);
  for (const [lang,bankId,courseUnitId,count] of [
    ['en','en-starter',null,50], ['en','en-starter','en-u-starter',5],
    ['ko','ko-starter',null,5], ['ko','ko-starter','ko-u-starter',50],
    ['ja','ja-kana-starter',null,1], ['ja','ja-n5-core',null,8],
    ['ja','ja-n5-core','ja-u-greet',5], ['ja','ja-kana-starter','ja-u-words1',50],
    ['ja','ja-n5-core','ja-u-words2',10],
  ] as const) {
    const request = { lang, bankId, count, order: 'sequential' as const, ...(courseUnitId ? { courseUnitId } : {}) };
    const result = await pickDailyWords(repo, user, lang, request);
    if (!result.ok) throw result.error;
    assert.equal(result.value.pick.unlockedJlptMax, lang === 'ja' ? (stable === 4 ? 'N4' : 'N5') : null);
    if (lang === 'ja' && !courseUnitId && bankId === 'ja-n5-core') assert.equal(result.value.words.length, filter ? 0 : 8);
    if (lang === 'en' && !courseUnitId) assert.equal(result.value.words.length, 23);
    if (lang === 'ko') assert.ok(result.value.words.length && result.value.words.every(word => word.studied));
    cases.push({ userId: user, request, ...result.value });
  }
}
await Bun.write(output, JSON.stringify(cases));
db.close();
