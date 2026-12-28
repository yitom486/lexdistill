import type { WarmupCommand } from '../../../packages/protocol/src/schemas/daily-warmup.ts';
import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, dest] = process.argv.slice(2);
assert(path && dest);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
const date = '2026-12-18';
if (process.argv[4] === 'actions') {
  const result = await repo.getOrCreateDailyStudyPlan(user, date, 'en');
  assert(result.ok && result.value.warmup);
  const { id: planId } = result.value;
  const original = db.query('SELECT warmup_json FROM daily_study_plans WHERE id=?').get(planId);
  assert(original && typeof original === 'object' && 'warmup_json' in original && typeof original.warmup_json === 'string');
  let state = result.value.warmup;
  const cases = [];
  for (const type of ['duration','replace','pause','resume','answer','answer','answer'] as const) {
    assert(state.current);
    const action: WarmupCommand['action'] = type === 'duration' ? { type, minutes:6 }
      : type === 'answer' ? { type, itemId: state.current.id, choice: state.history.length === 1 ? 0 : 1 }
      : { type };
    const command: WarmupCommand = { planId, date, language:'en', revision:state.revision, action };
    const saved = await repo.updateDailyWarmup(user, command);
    assert(saved.ok);
    state = saved.value;
    cases.push({ command, state });
  }
  assert(!state.current);
  const step = await repo.completeDailyPlanStep(user, 'step_cards', date, 'en');
  assert(step.ok && step.value.steps.some(s => s.id === 'step_cards' && s.done));
  db.run("UPDATE daily_study_plans SET warmup_json=?,completed_step_ids_json='[]' WHERE id=?", [original.warmup_json,planId]);
  await Bun.write(dest, JSON.stringify({ cases, plan:step.value }));
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'resume') {
  const result = await repo.getOrCreateDailyStudyPlan(user, date, 'en');
  assert(result.ok);
  const { id, warmup } = result.value;
  assert(warmup?.current);
  const answer = await repo.updateDailyWarmup(user, {
    planId: id, date, language: 'en', revision: warmup.revision,
    action: { type: 'answer', itemId: warmup.current.id, choice: 1 },
  });
  assert(answer.ok);
  const next = await repo.getOrCreateDailyStudyPlan(user, date, 'en');
  assert(next.ok);
  await Bun.write(dest, JSON.stringify(next.value));
  db.close();
  process.exit(0);
}
const expected = [];
for (const language of ['ja', 'ko', 'en'] as const) {
  assert((await repo.getLearnerProfile(user, language)).ok);
  if (language === 'ja') {
    for (const id of ['a','i','u','e','o','ka','ki','ku','ke','ko','sa','shi','su']) {
      for (let i = 0; i < 2; i++) assert((await repo.recordKanaPractice(user, 'kana_' + id, true, 'HIRAGANA')).ok);
    }
  } else if (language === 'en') {
    db.run("UPDATE learner_language_profiles SET learner_level='INTERMEDIATE', conversation_goal=1 WHERE user_id=? AND language='en'", [user]);
  }
  const level = await repo.getLevelInfo(user, language);
  const route = await repo.getCourseRoute(user, language);
  const plan = await repo.getOrCreateDailyStudyPlan(user, date, language);
  assert(level.ok && route.ok && plan.ok);
  expected.push({ language, level: level.value, route: route.value, plan: plan.value });
}
db.exec('DELETE FROM daily_study_plans; DELETE FROM unit_progress;');
await Bun.write(dest, JSON.stringify(expected));
db.close();
