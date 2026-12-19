import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { UpdateLearnerProfileSchema, type TargetLanguageCode, type LearnerProfile } from '../../../packages/protocol/src/schemas/profile.ts';

const [reference, native, result] = process.argv.slice(2) as [string, string, string];
const repo = new DrizzleLearnerRepository(reference);
const db = repo.getRawDb();
const user = 'student_web_01';
const day = '2026-12-19';
async function read(language?: TargetLanguageCode) {
  const p = await repo.getLearnerProfile(user, language);
  if (!p.ok) throw p.error;
  return p.value;
}
for (const track of ['en', 'ja', 'ko'] as const) await read(track);
db.run(`UPDATE learner_language_profiles SET total_cards_reviewed=37,streak_days=3,max_streak_days=4,
  overall_proficiency=0.6, daily_goal_cards=18 WHERE user_id=? AND language='ja'`, [user]);
db.run(`INSERT INTO study_activity_logs(id,user_id,language,activity_date,cards_reviewed_count)
  VALUES ('a',?,'ja',?,6)`, [user,day]);
db.run('VACUUM INTO ?', [native]);
const steps: [TargetLanguageCode, Partial<LearnerProfile>][] = [
  ['ja', { displayName: '小雪', studyGoal: 'JLPT_N3', examTargetScore: 145, examDate: '2028-02-29',
    learnerLevel: 'INTERMEDIATE', dailyGoalQuizzes: 100, dailyGoalNewWords: 0,
    wordLevelFilter: ['N4', 'N3', 'N4'], conversationGoal: true }],
  ['ja', { dailyGoalCards: 200 }],
  ['en', { studyGoal: 'IELTS', examTargetScore: 6.5, examDate: '2027-12-12' }],
  ['en', { studyGoal: 'CET6' }],
  ['ko', { studyGoal: 'DAILY_CONVERSATION', conversationGoal: false }],
  ['ja', {}],
  ['ja', { wordLevelFilter: null, examDate: null, examTargetScore: null }],
];
const cases = [];
for (const [language, changes] of steps) {
  const activeLanguage = (await read()).targetLanguage;
  const target = await read(language);
  const expected = UpdateLearnerProfileSchema.parse(target);
  const p = await repo.updateLearnerProfile(user, { targetLanguage: language, ...changes });
  if (!p.ok) throw p.error;
  const d = await repo.getDailyTaskProgress(user, day);
  if (!d.ok) throw d.error;
  cases.push({ edit: { activeLanguage, expected, changes }, saved: { profile: p.value, dailyTask: d.value } });
}
await Bun.write(result, JSON.stringify(cases));
db.close();
