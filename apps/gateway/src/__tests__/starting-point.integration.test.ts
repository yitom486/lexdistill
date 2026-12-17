import { expect, it } from 'bun:test';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';

it('applies the starting level after Today preloads and preserves the same active warmup, plan and language', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const get = async () => {
    const plan = await repo.getOrCreateDailyStudyPlan('newcomer', undefined, 'en');
    if (!plan.ok) throw plan.error;
    return plan.value;
  };
  try {
    const first = await get();
    expect(first.steps.map(s => s.id)).not.toContain('step_quiz');
    const save = await repo.updateLearnerProfile('newcomer', { targetLanguage: 'en', studyGoal: 'DAILY_CONVERSATION',
      learnerLevel: 'INTERMEDIATE', conversationGoal: true });
    expect(save.ok).toBe(true);
    const next = await get();
    expect(next.id).toBe(first.id);
    expect(next.focus).toEqual({ kind: 'conversation' });
    expect(next.steps.map(s => s.id)).toEqual(expect.arrayContaining(['step_reading', 'step_quiz']));
    expect(next.warmup).toMatchObject({ goal: 'DAILY_CONVERSATION', current: { kind: 'conversation' } });
    expect((await get()).steps).toEqual(next.steps);
    const answer = await repo.updateDailyWarmup('newcomer', {
      planId: next.id, date: next.planDate, revision: next.warmup!.revision, language: 'en',
      action: { type: 'answer', itemId: next.warmup!.current!.id, choice: 0 },
    });
    expect(answer.ok).toBe(true);
    const answered = await get();
    expect(answered.warmup?.history).toHaveLength(1);
    await repo.updateLearnerProfile('newcomer', { studyGoal: 'IELTS', conversationGoal: false, learnerLevel: 'NOVICE' });
    const lower = await get();
    expect(lower.id).toBe(first.id);
    expect(lower.focus).toBeUndefined();
    expect(lower.steps.map(s => s.id)).not.toContain('step_quiz');
    expect(lower.warmup).toEqual(answered.warmup);
    await repo.updateLearnerProfile('newcomer', { learnerLevel: 'ADVANCED' });
    const restored = await get();
    expect(restored.steps.filter(s => s.id === 'step_quiz')).toHaveLength(1);
    expect(restored.warmup).toEqual(answered.warmup);
    expect(restored.focus).toEqual({ kind: 'step', stepId: 'step_reading' });
    const marked = await repo.completeDailyPlanStep('newcomer', 'step_reading');
    if (!marked.ok) throw marked.error;
    expect(marked.value.focus).toBeUndefined();
    expect(marked.value.warmup).toEqual(answered.warmup);
  } finally { repo.getRawDb().close(); }
});

it('keeps the first question after pausing, changing the goal, resuming and refreshing', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const load = async () => {
    const plan = await repo.getOrCreateDailyStudyPlan('reader', undefined, 'en');
    if (!plan.ok || !plan.value.warmup) throw new Error('expected an active warmup');
    return plan.value;
  };
  try {
    const plan = await load();
    const act = async (type: 'pause' | 'resume', revision: number) => {
      const result = await repo.updateDailyWarmup('reader', {
        language: 'en', date: plan.planDate, planId: plan.id, revision, action: { type },
      });
      if (!result.ok) throw result.error;
      return result.value;
    };
    const paused = await act('pause', plan.warmup!.revision);
    const changed = await repo.updateLearnerProfile('reader', { studyGoal: 'DAILY_CONVERSATION', conversationGoal: true });
    expect(changed.ok).toBe(true);
    expect((await load()).warmup).toEqual(paused);
    const resumed = await act('resume', paused.revision);
    expect(resumed.current).toEqual(plan.warmup!.current);
    expect((await load()).warmup).toEqual(resumed);
  } finally { repo.getRawDb().close(); }
});
