import { expect, it } from 'bun:test';
import { ToolRegistry } from '@lexdistill/tool-core';
import { ok } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerGatewayTools } from '../transport/tools/register-tools.js';

const ctx = { userId: 'student', sessionId: 'ws' };
const prompt = { threadId: 'one', language: 'en' as const, text: '安排一周学习', active: () => true };
const day = 86_400_000;

async function fixture() {
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'en' });
  const db = repo.getRawDb();
  const now = Date.now();
  const at = (days: number) => now + days * day;
  const add = (answer: string, days: number, match: boolean, changed = false, choice = false) => {
    const time = at(days);
    db.run(`INSERT INTO coach_cloze(user_id,language,thread_id,news_title,source_ref,quote,answer,
        target_key,material_key,issued_at,answered_at,matches_original,changed_material,choices_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [ctx.userId, prompt.language, prompt.threadId, 'News', crypto.randomUUID(),
          'Private quotation ' + answer, answer, answer.toLowerCase(), crypto.randomUUID(), time - 1000, time,
          Number(match), Number(changed), choice ? JSON.stringify(['one', 'two', answer]) : null]);
  };
  const plan = async (threadId = prompt.threadId, userId = ctx.userId) => {
    // Reconnect on every read. Only the scoped learner database can supply the history.
    const tools = new ToolRegistry();
    const { studyTurns } = registerGatewayTools(tools, repo);
    const request = { ...ctx, userId };
    const result = await studyTurns.run(request, { ...prompt, threadId }, async () => {
      const advice = await tools.execute('learning.plan', { action: 'next' }, request);
      return advice.ok ? ok(JSON.stringify(advice.value)) : advice;
    });
    if (!result.ok) throw result.error;
    return JSON.parse(result.value);
  };
  return { add, at, repo, db, plan };
}

it('prioritizes repeated mismatches, separates recognition, and never leaks quotes or other threads', async () => {
  const { add, at, db, plan, repo } = await fixture();
  try {
    add('since', -3, true);
    add('until', -4, false);
    add('UNTIL', -2, false, true, true);
    add('before', -0.5, true, false, true);
    const result = await plan();
    expect(result).toMatchObject({ next: 'review_cloze',
      followUp: { target: 'UNTIL', format: 'choice', strategy: 'contrast', attempts: 2, mismatches: 2 },
      outlook: { kind: 'assisted', dueCount: 2, upcomingCount: 1, laterCount: 0,
        upcoming: [{ target: 'before', format: 'cloze', strategy: 'recall', dueAt: new Date(at(0.5)).toISOString() }] },
    });
    expect(result.outlook.due.map((row: { target: string }) => row.target)).toEqual(['UNTIL', 'since']);
    expect(JSON.stringify(result)).not.toContain('Private quotation');
    expect(await plan()).toMatchObject({ followUp: result.followUp });
    expect(JSON.stringify(await plan('another'))).not.toContain('UNTIL');
    await repo.updateLearnerProfile('other', { targetLanguage: 'en' });
    expect(JSON.stringify(await plan('one', 'other'))).not.toContain('UNTIL');
    expect(repo.practiceHistory(ctx.userId, 'en').observations).toBe(0);
    expect(db.query('SELECT count(*) AS n FROM coach_cloze').get()).toEqual({ n: 4 });
  } finally { db.close(); }
});

it('extends successful spaced recall beyond one day, then brings a new mismatch back to tomorrow', async () => {
  const { add, at, db, plan } = await fixture();
  try {
    add('until', -3, true);
    add('until', -2, true, true);
    const forecast = await plan();
    expect(forecast.outlook).toMatchObject({ dueCount: 0, upcomingCount: 1,
      upcoming: [{ target: 'until', strategy: 'maintenance', spacedRecalls: 1 }] });
    const due = Date.parse(forecast.outlook.upcoming[0].dueAt);
    expect(due).toBeGreaterThan(at(0));
    add('until', -1.9, true); // same-day repeat contributes no extra recall
    expect((await plan()).outlook.upcoming[0].dueAt).toBe(new Date(due).toISOString());
    add('until', -0.25, false, true);
    expect((await plan()).outlook.upcoming[0]).toMatchObject({
      strategy: 'retry', format: 'choice', dueAt: new Date(at(0.75)).toISOString(),
    });
    db.run('DELETE FROM coach_cloze');
    expect((await plan()).outlook).toBeUndefined();
  } finally { db.close(); }
});

it('counts later reviews and limits the number of targets carried into a prompt', async () => {
  const { add, plan, db } = await fixture();
  try {
    add('maintain', -10, true);
    add('maintain', -9, true, true);
    add('maintain', -2, true, true);
    for (let i = 0; i < 12; i++) {
      add('due' + i, -2, false);
      add('future' + i, -0.5, false);
    }
    const { outlook } = await plan();
    expect(outlook).toMatchObject({ dueCount: 12, upcomingCount: 12, laterCount: 1, nextLaterAt: expect.any(String) });
    expect(outlook.due).toHaveLength(3);
    expect(outlook.upcoming).toHaveLength(5);
    expect(JSON.stringify(outlook)).not.toContain('maintain');
  } finally { db.close(); }
});

it('keeps very overdue targets visible and reports the days hidden by the example limit', async () => {
  const { add, plan, db } = await fixture();
  try {
    add('oldest', -10, true);
    add('recent', -3, false);
    add('recent', -2, false, true);
    for (let i = 0; i < 6; i++) add('item' + i, -0.8, true);
    add('later', -3, true);
    add('later', -2, true, true);
    const result = await plan();
    expect(result.followUp.target).toBe('oldest');
    expect(result.outlook.upcomingCount).toBe(7);
    expect(result.outlook.upcomingByDay.map((entry: { count: number }) => entry.count)).toEqual([6, 1]);
    expect(result.outlook.upcoming).toHaveLength(5);
  } finally { db.close(); }
});

it('keeps a full day between the last repeat and the next fresh context', async () => {
  const { add, at, plan, db } = await fixture();
  try {
    add('since', -1.1, true);
    add('since', -0.3, true);
    const result = await plan();
    expect(result.outlook.dueCount).toBe(0);
    expect(result.outlook.upcoming[0].dueAt).toBe(new Date(at(0.7)).toISOString());
  } finally { db.close(); }
});

it('keeps an independent daily recommendation ahead of overdue assisted practice', async () => {
  const { add, plan, db, repo } = await fixture();
  try {
    add('until', -3, false);
    const session = repo.assessment(ctx.userId, 'en');
    const file = { format: 'json' as const, rights: 'original' as const, url: null, label: 'Original',
      text: JSON.stringify(Array.from({ length: 4 }, (_, i) => ({
        id: 'question' + i, language: 'en', skillId: 'en.reading.inference', type: 'choice', level: 'B1',
        passage: 'Unseen paragraph ' + i, prompt: 'Unseen question ' + i, options: ['Morning', 'Evening'],
        answer: 'A', explanation: 'Private explanation',
      }))) };
    session.commit(file, session.preview(file).token);
    const origins = session.library().items.map(item => item.origins[0]!.id).slice(0, 3);
    const paper = session.open({ origins, mode: 'practice', requestId: 'manual' });
    await session.answer(paper.id, { answers: ['B', 'A', 'B'], assistance: 'declared-solo', revision: 0 }, 'submit');
    const result = await plan();
    expect(result).toMatchObject({ next: 'find_material', daily: { status: 'short' }, outlook: { dueCount: 1 } });
    expect(result.followUp).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/Unseen|Private|token/);
    expect(session.list()).toHaveLength(1);
  } finally { db.close(); }
});

it('uses the corrected choice for the next format without treating it as spaced recall', async () => {
  const { add, at, plan, db } = await fixture();
  try {
    add('since', -0.9, false);
    add('since', -0.8, true, false, true);
    const corrected = (await plan()).outlook.upcoming[0];
    expect(corrected).toMatchObject({ strategy: 'recall', format: 'cloze', spacedRecalls: 0,
      attempts: 2, mismatches: 1, dueAt: new Date(at(0.2)).toISOString() });
    add('since', -0.2, false);
    expect((await plan()).outlook.upcoming[0].strategy).toBe('retry');
  } finally { db.close(); }
});
