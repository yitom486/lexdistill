import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import assert from 'node:assert/strict';

const [path, output] = process.argv.slice(2) as [string, string];
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const userId = 'student_web_01';
const snapshots = [];
for (const language of ['en', 'ja', 'ko'] as const) {
  if (language === 'en') {
    for (let i = 0; i < 205; i++) await repo.recordDictionarySearch(userId, language, 'word-' + i, i);
    await repo.recordDictionarySearch(userId, language, 'Apple', 5, 'old');
    await repo.recordDictionarySearch(userId, language, 'apple', 1, 'lower');
    await repo.recordDictionarySearch(userId, language, ' Apple ', 0);
  } else if (language === 'ja') {
    await repo.recordDictionarySearch(userId, language, '古い', 1);
    for (let i = 0; i < 24; i++) await repo.recordDictionarySearch(userId, language, '水', i, 'entry-' + i);
  }
  await repo.recordDictionarySearch('other', language, 'private', 3);
  // Deliberately make the latest insertion older by timestamp. Equal timestamps are common too.
  db.run(`UPDATE dictionary_search_history SET created_at=CASE WHEN query='Apple'
    THEN '2026-01-01T00:00:00.000Z' ELSE '2026-03-01T00:00:00.000Z' END WHERE language=?`, [language]);
  for (const limit of [0, 2, 8, 20, 101]) {
    const result = await repo.getDictionarySearchHistory(userId, language, Math.max(1, Math.min(limit, 20)));
    if (!result.ok) throw result.error;
    if (language === 'en' && limit === 2) {
      assert.deepEqual(result.value.map(r => [r.query, r.hitCount, r.topEntryId]),
        [['Apple', 0, undefined], ['apple', 1, 'lower']]);
    }
    if (language === 'ja' && limit === 8) assert.deepEqual(result.value.map(r => r.topEntryId), ['entry-23']);
    if (language === 'en' && limit === 101) assert.equal(result.value.length, 20);
    if (language === 'ko') assert.equal(result.value.length, 0);
    snapshots.push({ userId, language, items: result.value });
  }
}
await Bun.write(output, JSON.stringify(snapshots));
db.close();
