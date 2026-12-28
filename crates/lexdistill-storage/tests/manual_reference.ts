import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { initFsrsState } from '../../../packages/learning-algorithms/src/fsrs.ts';
import { DailyTaskProgressSchema } from '../../../packages/protocol/src/schemas/profile.ts';
import { setSystemTime } from 'bun:test';
import assert from 'node:assert/strict';

const [reference, native, result] = process.argv.slice(2) as [string, string, string];
const repo = new DrizzleLearnerRepository(reference);
const db = repo.getRawDb();
const user = 'student_web_01';
setSystemTime(new Date('2028-02-28T10:00:00Z'));
for (const targetLanguage of ['ja', 'ko', 'en'] as const) {
  assert((await repo.updateLearnerProfile(user, { targetLanguage, dailyGoalCards: 1, dailyGoalQuizzes: 1 })).ok);
}
assert((await repo.saveCard({ id: 'card', userId: user, language: 'en', type: 'VOCABULARY',
  front: 'water', back: '水', tags: [], fsrs: initFsrsState(new Date(1000)) })).ok);
assert((await repo.recordDailyActivity(user, { reading: 2, listeningMinutes: 8, date: '2028-02-28' })).ok);
db.run('VACUUM INTO ?', [native]);
const cases = [];
for (const [date, language, kinds] of [
  ['2028-02-28', 'en', ['cards', 'quizzes', 'quizzes']],
  ['2028-02-28', 'ja', ['quizzes', 'cards']],
  ['2028-02-29', 'en', ['quizzes', 'cards', 'cards']],
  ['2028-03-01', 'ko', ['cards']],
  ['2028-03-02', 'en', ['cards', 'quizzes']],
] as const) {
  for (const kind of kinds) {
    const now: number = Date.parse(date + 'T12:00:00Z') + cases.length * 1000;
    setSystemTime(new Date(now));
    const before = await repo.getDailyTaskProgress(user, date, language);
    if (!before.ok) throw before.error;
    const expectedCount = kind === 'cards' ? before.value.cardsReviewedCount : before.value.quizzesCount;
    const saved = await repo.recordDailyActivity(user, { language, date, [kind]: 1 });
    if (!saved.ok) throw saved.error;
    cases.push({ now, input: { language, date, kind, expectedCount }, saved: DailyTaskProgressSchema.parse(saved.value) });
  }
}
for (const [language, durationMs] of [['en',15000],['en',60000],['ja',7500],['ko',22500]] as const) {
  const date = '2028-03-03';
  const now: number = Date.parse(date + 'T12:00:00Z') + cases.length * 1000;
  setSystemTime(new Date(now));
  const before = await repo.getDailyTaskProgress(user, date, language);
  if (!before.ok) throw before.error;
  const saved = await repo.recordDailyActivity(user, { language, date, listeningMinutes:durationMs / 60000 });
  if (!saved.ok) throw saved.error;
  const input = { language, date, kind:'listening', expectedMinutes:before.value.listeningMinutes, durationMs };
  cases.push({now, input, saved:DailyTaskProgressSchema.parse(saved.value)});
}
await Bun.write(result, JSON.stringify(cases));
db.close();
