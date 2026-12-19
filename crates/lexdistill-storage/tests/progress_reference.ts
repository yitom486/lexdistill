import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { DailyTaskProgressSchema, LearnerProfileSchema } from '../../../packages/protocol/src/schemas/profile.ts';
import assert from 'node:assert/strict';

const [reference, native, result] = process.argv.slice(2) as [string, string, string];
const repo = new DrizzleLearnerRepository(reference);
const db = repo.getRawDb();
const user = 'student_web_01';
const day = '2026-12-19';
assert((await repo.updateLearnerProfile(user, {
  targetLanguage: 'ja', displayName: '雪', studyGoal: 'JLPT_N3', examDate: '2027-01-15',
  examTargetScore: 145, dailyGoalCards: 7, dailyGoalQuizzes: 2, conversationGoal: true,
})).ok);
db.run(`UPDATE learner_language_profiles SET word_level_filter_json='["N3","N2","N3"]',
  streak_days=4, max_streak_days=6, total_cards_reviewed=36, last_active_date=?
  WHERE user_id=? AND language='ja'`, [day, user]);
db.run(`UPDATE learner_language_profiles SET word_level_filter_json='bad',study_goal='DAILY_CONVERSATION'
  WHERE user_id=? AND language='en'`, [user]);
db.run(`INSERT INTO study_activity_logs(id,user_id,language,activity_date,quizzes_count,cards_reviewed_count,
  listening_minutes,mistakes_resolved_count,reading_count,is_goal_completed,intensity_level,completed_at)
  VALUES ('a',?,'ja',?,3,7,12,1,5,1,3,'2026-12-19T11:05:32.000Z'),
         ('b',?,'en',?,2,1,0,0,0,0,1,NULL),
         ('c','another','ja',?,99,99,0,0,0,0,1,NULL)`, [user,day,user,day,day]);
db.run('VACUUM INTO ?', [native]);

async function read(uid: string, date: string, lang?: string) {
  const p = await repo.getLearnerProfile(uid, lang);
  const d = await repo.getDailyTaskProgress(uid, date, lang);
  if (!p.ok) throw p.error;
  if (!d.ok) throw d.error;
  return { profile: LearnerProfileSchema.parse(p.value), dailyTask: DailyTaskProgressSchema.parse(d.value) };
}
await Bun.write(result, JSON.stringify([
  await read(user, day), await read(user, day, 'en'), await read(user, day, 'ko'),
  await read(user, '2026-12-20'), await read('fresh', day),
]));
db.close();
