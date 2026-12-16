import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import type { DailyStudyPlan } from '@lexdistill/learner-core';

it('persists local goal practice, feedback and pause across restart without redrawing or accepting a stale answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lex-today-'));
  const file = join(dir, 'today.db');
  let repo = new DrizzleLearnerRepository(file);
  const routes = () => createLearningProgressRoutes({ repo } as GatewayDeps);
  const root = '/api/learning/plan/';
  const load = async (language = 'en') => {
    const res = await routes().request(root + 'owner?lang=' + language);
    expect(res.ok).toBe(true);
    return await res.json() as DailyStudyPlan;
  };
  const command = (plan: DailyStudyPlan, action: object, user = 'owner') => routes().request(root + user + '/warmup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ planId: plan.id, language: plan.language, date: plan.planDate, revision: plan.warmup!.revision, action }),
  });
  try {
    await repo.updateLearnerProfile('owner', { targetLanguage: 'en', studyGoal: 'IELTS', conversationGoal: true });
    const first = await load();
    expect(first.warmup).toBeDefined();
    const warmup = first.warmup!;
    expect(warmup.current?.kind).toBe('conversation');
    expect(warmup.current).not.toHaveProperty('answer');
    expect(warmup.goal).toBe('IELTS');
    expect((await load()).warmup).toEqual(warmup);
    const reply = { type: 'answer', itemId: warmup.current!.id, choice: 0 };
    expect((await command(first, reply, 'other')).ok).toBe(false);
    expect((await command(first, { ...reply, choice: 99 })).ok).toBe(false);
    expect((await command(first, { ...reply, correct: true })).ok).toBe(false);
    expect((await command(first, reply)).ok).toBe(true);
    expect((await command(first, reply)).ok).toBe(false);
    const answered = await load();
    expect(answered.warmup!.history).toHaveLength(1);
    expect(answered.warmup!.history[0]?.feedback).toBeTruthy();
    expect(answered.warmup!.current?.kind).toBe('reading');
    expect((await command(answered, { type: 'replace' })).ok).toBe(true);
    const swapped = await load();
    expect(swapped.warmup!.current?.id).not.toBe(answered.warmup!.current?.id);
    expect((await command(swapped, { type: 'duration', minutes: 6 })).ok).toBe(true);
    const longer = await load();
    expect(longer.warmup!.minutes).toBe(6);
    expect((await command(longer, { type: 'pause' })).ok).toBe(true);
    const paused = await load();
    expect(paused.warmup!.paused).toBe(true);
    expect((await command(paused, { type: 'answer', itemId: paused.warmup!.current!.id, choice: 1 })).ok).toBe(false);
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    expect((await load()).warmup).toEqual(paused.warmup);
    expect((await command(paused, { type: 'resume' })).ok).toBe(true);
    const resumed = await load();
    expect(resumed.warmup!.paused).toBe(false);
    expect((await command(resumed, { type: 'duration', minutes: 2 })).ok).toBe(true);
    const done = await load();
    expect(done.warmup!.history).toEqual(answered.warmup!.history);
    expect(done.warmup!.current).toBeNull();
    expect(done.steps).toEqual(first.steps);
    await repo.updateLearnerProfile('owner', { targetLanguage: 'ja', studyGoal: 'JLPT_N2', conversationGoal: true });
    const ja = await load('ja');
    expect(ja.warmup).toMatchObject({ goal: 'JLPT_N2', history: [], current: { kind: 'conversation' } });
    expect((await load()).warmup).toEqual(done.warmup);
  } finally {
    repo.getRawDb().close();
    rmSync(dir, { recursive: true, force: true });
  }
});
