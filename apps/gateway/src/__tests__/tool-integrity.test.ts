import { expect, it } from 'bun:test';
import { BusinessError, err } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';

const ctx = { userId: 'student_web_01', sessionId: 'owned' };
async function check(run: (server: GatewayServer, repo: DrizzleLearnerRepository) => Promise<void>) {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
  try { await run(server, repo); }
  finally { await server.telemetry.shutdown(); repo.getRawDb().close(); }
}

it('progress rejects retired placeholders, incomplete attempts and failed storage', () => check(async (server, repo) => {
  const write = (args: unknown) => server.toolRegistry.execute('learning.progress', args, ctx);
  for (const action of ['review_card', 'resolve_mistake', 'record_quiz_attempt', 'upsert_skill']) {
    expect((await write({ action })).ok).toBe(false);
  }
  const failure = new BusinessError('E_STORE', '写入失败', 'DATABASE');
  repo.recordQuizAttempt = async () => err(failure);
  expect(await write({ action: 'record_quiz_attempt', questionId: 'q1', userAnswer: 'で',
    isCorrect: true, testedSkillId: 'ja', score: 1 })).toEqual(err(failure));
}));

it('review owns the card, persists FSRS once and rejects replay of the same due date', () => check(async (server, repo) => {
  await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'ja' });
  const cards = await repo.getDueCards(ctx.userId);
  if (!cards.ok || !cards.value[0]) throw new Error('missing seeded card');
  const { id, fsrs } = cards.value[0];
  const input = { cardId: id, rating: 'GOOD', expectedDueAt: fsrs.dueAt };
  const review = (userId: string) => server.toolRegistry.execute('flashcards.review', input, { ...ctx, userId });
  expect((await review('other')).ok).toBe(false);
  const same = await Promise.all([review(ctx.userId), review(ctx.userId)]);
  expect(same.filter(r => r.ok)).toHaveLength(1);
  expect((await review(ctx.userId)).ok).toBe(false);
  const fresh = await repo.getFlashcard(ctx.userId, id);
  expect(fresh.ok && fresh.value.fsrs.reps).toBe(fsrs.reps + 1);
}));

it('plan queries cannot mark a step complete and an invented mistake cannot be resolved', () => check(async server => {
  const registry = server.toolRegistry;
  expect(registry.get('learning.plan')?.permission).toBe('READ');
  expect(registry.get('learning.complete_step')?.permission).toBe('WRITE');
  expect((await registry.execute('learning.plan', { action: 'complete_step', stepId: 'x' }, ctx)).ok).toBe(false);
  expect((await registry.execute('mistakes.resolve', { userId: ctx.userId, mistakeId: 'none' }, ctx)).ok).toBe(false);
}));

it('skill attempts accumulate and a plan preview does not persist a plan', () => check(async (server, repo) => {
  await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'ja' });
  const skillId = 'ja.grammar.test';
  for (const isCorrect of [false, true]) {
    const saved = await server.toolRegistry.execute('learning.progress',
      { action: 'upsert_skill', skillId, isCorrect }, ctx);
    expect(saved.ok).toBe(true);
  }
  const profile = await repo.getProfileSnapshot(ctx.userId, 'ja');
  if (!profile.ok) throw profile.error;
  expect(profile.value.allMetrics.find(m => m.id === skillId)).toMatchObject({
    totalAttempts: 2, correctAttempts: 1, consecutiveErrors: 0, proficiency: 0.5,
  });
  const rows = () => repo.getRawDb().query('SELECT * FROM daily_study_plans').all();
  const before = rows();
  expect((await server.toolRegistry.execute('learning.plan', { action: 'get' }, ctx)).ok).toBe(true);
  expect(rows()).toEqual(before);
}));
