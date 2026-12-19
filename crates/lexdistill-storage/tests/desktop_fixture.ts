// Real Gateway schema and reference commit. Only used with isolated test databases.
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { initFsrsState, scheduleFsrsReview } from '../../../packages/learning-algorithms/src/fsrs.ts';
import assert from 'node:assert/strict';

const [native, reference] = process.argv.slice(2) as [string, string];
const uid = 'rc3';
const repo = new DrizzleLearnerRepository(native);
const db = repo.getRawDb();
const now = new Date();
const today = now.toISOString().slice(0, 10);
const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
assert((await repo.getLearnerProfile(uid)).ok);
db.run("UPDATE learner_language_profiles SET daily_goal_cards=1,daily_goal_quizzes=1, streak_days=3,max_streak_days=3,last_active_date=? WHERE user_id=? AND language='en'", [yesterday, uid]);
assert((await repo.recordDailyActivity(uid, { quizzes: 1, reading: 3, date: today })).ok);
const state = initFsrsState(new Date(1000));
for (const language of ['en', 'ja', 'ko'] as const) {
  assert((await repo.saveCard({ id: 'card-' + language, userId: uid, language, type: 'VOCABULARY',
    front: '词', back: '义', tags: [], fsrs: state })).ok);
}
db.run('VACUUM INTO ?', [reference]);
db.close();
const oracle = new DrizzleLearnerRepository(reference);
for (const language of ['en', 'ja', 'ko']) {
  const card = await oracle.getFlashcard(uid, 'card-' + language);
  if (!card.ok) throw card.error;
  const scheduled = scheduleFsrsReview({ state, rating: 'GOOD', now });
  assert(scheduled.ok);
  const result = await oracle.commitReviewOutcome({
    userId: uid, card: { ...card.value, fsrs: scheduled.value.state }, rating: 'GOOD', scheduled: scheduled.value,
  });
  assert(result.ok);
}
oracle.getRawDb().close();
