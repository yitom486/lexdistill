import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import assert from 'node:assert/strict';

const [path, output] = process.argv.slice(2) as [string, string];
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const userId = 'student_web_01';
const snapshots = [];
for (const language of ['en', 'ja', 'ko'] as const) {
  const word = { userId, language, headword: '生', reading: 'せい' };
  for (const source of ['lookup', 'reading', 'import', 'collect'] as const) {
    assert((await repo.recordTermExposure({ ...word, source,
      ...(source === 'collect' ? { markCollected: true, flashcardId: 'card-1' } : {}) })).ok);
  }
  assert((await repo.recordTermExposure({ ...word, reading: 'なま', source: 'lookup' })).ok);
  assert((await repo.recordTermExposure({ ...word, userId: 'other', headword: 'private', source: 'reading' })).ok);
  if (language === 'ko') {
    for (let i = 0; i < 2; i++) {
      await repo.recordDictionarySearch(userId, language, '약속', 0);
    }
    for (const count of [1, 0]) {
      const backfill = await repo.backfillEncounteredTermsFromHistory(userId, language);
      if (!backfill.ok) throw backfill.error;
      assert.equal(backfill.value.terms, count);
    }
  }
  if (language === 'en') {
    for (let i = 0; i < 103; i++) {
      assert((await repo.recordTermExposure({ userId, language, headword: 'word-' + i, source: 'reading' })).ok);
    }
  }
  // Same timestamp exercises rowid order. The most frequent word is outside the latest 100 in English.
  db.run(`UPDATE encountered_terms SET first_seen_at='2026-01-01T00:00:00Z',
    last_seen_at=CASE WHEN reading='せい' THEN '2026-02-01T00:00:00Z' ELSE '2026-03-01T00:00:00Z' END
    WHERE language=?`, [language]);
  for (const limit of [0, 2, 50, 101]) {
    const result = await repo.listEncounteredTerms(userId, language, limit);
    if (!result.ok) throw result.error;
    if (language === 'ko' && limit === 50) {
      assert.equal(result.value.find(term => term.headword === '약속')?.exposureCount, 2);
    }
    snapshots.push({ userId, language, terms: result.value });
  }
}
await Bun.write(output, JSON.stringify(snapshots));
db.close();
