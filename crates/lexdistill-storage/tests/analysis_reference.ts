import assert from 'node:assert/strict';
import {proposeTemplateFromSnapshot} from '../../../packages/learning/src/practice-proposal.ts';
import { setSystemTime } from 'bun:test';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { buildAnalysisSnapshot } from '../../../apps/gateway/src/modules/learning-progress/application/learning-analysis.ts';
import { buildLocalRuleReport } from '../../../packages/ai-content/src/analysis-rules.ts';
import { LearningAnalysisReportSchema } from '../../../packages/protocol/src/schemas/learning-analysis.ts';

const [path, result, today = '2026-12-26'] = process.argv.slice(2);
assert(path && result && !await Bun.file(path).exists());
const user = 'student_web_01';
const now = today + 'T23:59:59.999Z';
setSystemTime(new Date(now));
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const languages = ['en', 'ja', 'ko'] as const;
assert((await repo.updateLearnerProfile(user, {
  targetLanguage: 'en', studyGoal: 'IELTS', examTargetScore: 7, dailyGoalQuizzes: 8,
})).ok);
for (const language of languages) assert((await repo.getLearnerProfile(user, language)).ok);
db.run("UPDATE learner_language_profiles SET streak_days=6,max_streak_days=6 WHERE user_id=? AND language!='ko'", [user]);
db.run("UPDATE learner_language_profiles SET daily_goal_quizzes=3 WHERE user_id=? AND language!='en'", [user]);
db.run(`INSERT INTO study_activity_logs(id,user_id,language,activity_date,quizzes_count)
  VALUES ('a',?,'en',?,2),('b',?,'ja',?,3),('c',?,'ko',?,3),('d','other','ko',?,99)`,
  [user,today,user,today,user,today,today]);
for (const [id,name,totalAttempts,correctAttempts,consecutiveErrors,proficiency] of [
  ['en.z','第三项',6,1,0,.17], ['en.b','动词时态',2,0,2,0], ['en.a','段落主旨',5,2,1,.425],
  ['jp.basic','助词',4,0,1,0], ['jp.listen','听力',5,3,0,.6],
  ['ko.new','未练习',0,0,0,0], ['ko.single','仅一次',1,0,1,0],
] as const) {
  const metric = {id,name,dimension:'GRAMMAR' as const,totalAttempts,correctAttempts,consecutiveErrors,proficiency,
    status:'WEAKNESS' as const};
  assert((await repo.saveSkillMetric(user,metric)).ok);
  assert((await repo.saveSkillMetric('other',{...metric,name:'其他人',totalAttempts:5,correctAttempts:0})).ok);
}
db.run("UPDATE skill_metrics SET status='STRENGTH' WHERE language='en'");
db.run("DELETE FROM flashcards");
const card = db.query(`INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs)
  VALUES (?,?,?,'VOCABULARY','river','河','[]',?)`);
const schedule = (dueAt:string) => JSON.stringify({
  state:'REVIEW',difficulty:4,stability:2,reps:3,lapses:1,lastReviewedAt:'2019-12-30T00:00:00.000Z',dueAt,
});
for (let i=0; i<203; i++) card.run('c'+i,user,'en',schedule('2020-01-01T00:00:00.000Z'));
card.run('later',user,'en',schedule('2099-01-01T00:00:00.000Z'));
card.run('later-ja',user,'ja',schedule('2099-01-01T00:00:00.000Z'));
card.run('foreign','other','ko',schedule(now));
db.run(`INSERT INTO mistakes(id,user_id,language,question_id,question,last_user_submission,last_grading,
  recorded_at,retry_count,consecutive_correct,is_resolved)
  SELECT id,owner,lang,'q','{}','answer','{}',?,0,0,resolved FROM (
    SELECT 'm1' id,? owner,'en' lang,0 resolved UNION ALL SELECT 'm2',?,'en',1
    UNION ALL SELECT 'm3','other','en',0 UNION ALL SELECT 'm4',?,'ja',1)`,[now,user,user,user]);
async function reports() {
  return Promise.all(languages.map(async language => {
    const res = await buildAnalysisSnapshot(repo, user, language);
    if (!res.ok) throw res.error;
    return LearningAnalysisReportSchema.parse(buildLocalRuleReport(res.value, res.value.assembledAt));
  }));
}
const plans: unknown[] = [];
for (const language of languages) {
  db.run("UPDATE learner_profiles SET target_language=? WHERE user_id=?", [language,user]);
  const res = await buildAnalysisSnapshot(repo, user);
  assert(res.ok);
  const { studyGoal, dailyTask, dueCardsCount, unresolvedMistakesCount, practiceEvidence, weaknesses } = res.value;
  const observed = practiceEvidence!.skills.filter(s => weaknesses.some(w => w.skillId === s.skillId))
    .sort((a,b) => a.accuracy-b.accuracy || b.attempts-a.attempts || a.skillId.localeCompare(b.skillId)).slice(0,3);
  plans.push({
    next: { operation:'studyPlan', userId:user, language, studyGoal, dailyTask, dueCardsCount, unresolvedMistakesCount,
      attempts: practiceEvidence!.attempts, observed, today: repo.assessment(user, language).todayPractice() },
    proposal: { operation:'studyProposal', userId:user, language,
      ...proposeTemplateFromSnapshot(res.value, language) },
  });
}
db.run("UPDATE learner_profiles SET target_language='en' WHERE user_id=?", [user]);
const todayReports = await reports();
assert.deepEqual(todayReports.map(r => r.suggestions.map(s => s.kind)), [
  ['WEAKNESS','WEAKNESS','PLAN','PLAN','TIP'], ['ENCOURAGEMENT'], [],
]);
assert.match(todayReports[0]!.suggestions[2]!.detail, /203 张/);
assert.match(todayReports[0]!.suggestions[4]!.detail, /2\/8/);
setSystemTime(new Date(Date.parse(now) + 1));
const tomorrow = await reports();
await Bun.write(result, JSON.stringify({today:todayReports,tomorrow,plans}));
await Bun.write(path, db.serialize());
db.close();
