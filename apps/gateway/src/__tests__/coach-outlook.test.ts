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
  const plan = async (threadId = prompt.threadId, userId = ctx.userId, prepare = false) => {
    // Reconnect on every read. Only the scoped learner database can supply the history.
    const tools = new ToolRegistry();
    const { studyTurns } = registerGatewayTools(tools, repo);
    const request = { ...ctx, userId };
    const result = await studyTurns.run(request, { ...prompt, threadId }, async () => {
      const advice = await tools.execute('learning.plan', { action: 'next', prepare }, request);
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
    expect((await plan(prompt.threadId, ctx.userId, true)).prepared).toBeUndefined();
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

it('selects the next due target with usable local evidence and reports gaps without crossing owners or languages', async () => {
  const { add, plan, db, repo } = await fixture();
  try {
    const now = new Date().toISOString();
    for (const [id, userId, language, content] of [
      ['foreign', 'other', 'en', 'Nothing before lunch.'], ['wrong', ctx.userId, 'ja', 'Nothing before class.'],
      ['book', ctx.userId, 'en', 'Since Monday we have been busy.'],
    ] as const) {
      const saved = await repo.saveDocument({ id, title: 'Source', userId, language, content,
        sourceKind: 'user_import', createdAt: now, updatedAt: now });
      if (!saved.ok) throw saved.error;
    }
    const prepare = () => plan(prompt.threadId, ctx.userId, true);
    expect((await prepare()).prepared).toMatchObject({ kind: 'explore', sources: [{ documentId: 'book' }] });
    add('before', -3, false);
    const gap = await prepare();
    expect(gap.prepared).toMatchObject({ kind: 'unavailable', checked: 1 });
    expect(JSON.stringify(gap)).not.toContain('Nothing before');
    add('since', -2, true);
    expect(await prepare()).toMatchObject({ followUp: { target: 'since' }, prepared: {
      kind: 'review', format: 'cloze', answer: 'Since', quote: 'Since Monday we have been busy.', skipped: 1,
    } });
    expect((await plan()).followUp.target).toBe('before');
    expect(db.query('SELECT count(*) AS n FROM coach_cloze').get()).toEqual({ n: 2 });
  } finally { db.close(); }
});

it('finds a verified skill example beyond the catalog preview and excludes early retries', async () => {
  const { add, plan, db, repo } = await fixture();
  try {
    const time = new Date().toISOString();
    const metric = await repo.saveSkillMetric(ctx.userId, { id: 'en.grammar.contrast', name: 'even though',
      dimension: 'GRAMMAR', totalAttempts: 5, correctAttempts: 1, consecutiveErrors: 2, status: 'WEAKNESS', proficiency: 0.2 });
    if (!metric.ok) throw metric.error;
    const sentence = 'Even though it was cold, we swam.';
    const saved = await repo.saveDocument({ id: 'local', userId: ctx.userId, language: 'en', sourceKind: 'user_import',
      title: 'Original', content: 'A different example. '.repeat(50) + sentence, createdAt: time, updatedAt: time });
    if (!saved.ok) throw saved.error;
    const prepare = () => plan(prompt.threadId, ctx.userId, true);
    expect((await prepare()).prepared).toMatchObject({ kind: 'focus', answer: 'Even though', format: 'cloze', quote: sentence });
    add('EVEN THOUGH', -0.1, true);
    expect((await prepare()).prepared.kind).not.toBe('focus');
  } finally { db.close(); }
});

it('adjusts the next lesson to delayed recall, separating choices and same-day corrections', async () => {
  const { add, plan, db, at } = await fixture();
  try {
    add('unless', -12, false);
    add('unless', -10, true, true, true);
    add('unless', -8, false, true);
    add('unless', -7.9, true);
    add('unless', -6, true, true, true);
    add('unless', -4, false, true);
    const stuck = (await plan()).followUp;
    expect(stuck).toMatchObject({ strategy: 'contrast', format: 'choice',
      effect: { state: 'stalled', tested: 2, matched: 0 } });
    add('unless', -2, true, true, true);
    expect((await plan()).followUp).toMatchObject({ strategy: 'recall', effect: stuck.effect });
    add('unless', -0.25, true, true);
    expect((await plan()).outlook.upcoming[0]).toMatchObject({
      strategy: 'transfer', dueAt: new Date(at(0.75)).toISOString(), effect: { state: 'recovered', tested: 3, matched: 1 },
    });
  } finally { db.close(); }
});

it('counts all goals, reports a later slip and re-evaluates after the original evidence disappears', async () => {
  const { add, plan, db } = await fixture();
  try {
    add('often', -15, true);
    add('often', -13, true, true);
    add('often', -8, true, true);
    for (let i = 0; i < 6; i++) add('new' + i, -0.2, true, false, true);
    expect((await plan()).outlook.evaluation).toMatchObject({ targets: 7, unverified: 6, repeated: 1, tested: 2, matched: 2 });
    add('often', -2, false, true);
    const slip = await plan();
    expect(slip.outlook.evaluation).toMatchObject({ slipped: 1, repeated: 0, tested: 3, matched: 2 });
    expect(slip.followUp).toMatchObject({ strategy: 'retry', effect: { state: 'slipped', tested: 3, matched: 2 } });
    db.run("DELETE FROM coach_cloze WHERE target_key='often' AND matches_original=1");
    expect((await plan()).outlook.evaluation).toMatchObject({ targets: 7, unverified: 7, tested: 0, matched: 0 });
    expect((await plan('other')).outlook).toBeUndefined();
  } finally { db.close(); }
});

it('prepares exact local examples for unsegmented Japanese and Korean without returning a clipped sentence', async () => {
  for (const [language, focus, sentence] of [
    ['ja', 'まで', '駅まで歩きます。'], ['ko', '까지', '학교까지 걸어요.'],
  ] as const) {
    const { db, repo, add } = await fixture();
    try {
      const track = await repo.updateLearnerProfile(ctx.userId, { targetLanguage: language });
      if (!track.ok) throw track.error;
      add(focus, -3, true);
      db.run('UPDATE coach_cloze SET language=?', [language]);
      const time = new Date().toISOString();
      const save = async (content: string) => {
        const result = await repo.saveDocument({ id: 'example', userId: ctx.userId, language, sourceKind: 'user_import',
          title: 'Notes', content, createdAt: time, updatedAt: time });
        if (!result.ok) throw result.error;
      };
      const tools = new ToolRegistry();
      const { studyTurns } = registerGatewayTools(tools, repo);
      const prepare = async () => {
        const answer = await studyTurns.run(ctx, { ...prompt, language }, async () => {
          const res = await tools.execute('learning.plan', { action: 'next', prepare: true }, ctx);
          return res.ok ? ok(JSON.stringify(res.value)) : res;
        });
        if (!answer.ok) throw answer.error;
        return JSON.parse(answer.value).prepared;
      };
      await save('長'.repeat(430) + sentence);
      expect(await prepare()).toMatchObject({ kind: 'unavailable' });
      await save(sentence);
      expect(await prepare()).toMatchObject({ kind: 'review', quote: sentence, answer: focus });
    } finally { db.close(); }
  }
});
