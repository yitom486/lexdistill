import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolRegistry } from '@lexdistill/tool-core';
import { ok, err, BusinessError } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerGatewayTools } from '../transport/tools/register-tools.js';

const context = { userId: 'learner', sessionId: 'ws:coach' };
const scope = { language: 'en' as const, threadId: 'conversation', active: () => true };
const quote = 'We waited until noon.';
const second = 'Read until sunset.';

async function fixture() {
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.updateLearnerProfile(context.userId, { targetLanguage: 'en' });
  const now = new Date().toISOString();
  const save = (content: string) => repo.saveDocument({
    id: 'book', title: 'Notes', userId: context.userId, language: 'en', content, sourceKind: 'user_import',
    createdAt: now, updatedAt: now,
  });
  await save(quote + ' ' + second);
  const db = repo.getRawDb();
  const connect = () => {
    const tools = new ToolRegistry();
    const { studyTurns } = registerGatewayTools(tools, repo);
    const ask = (sentence = quote, output = sentence.replace('until', '____')) =>
      studyTurns.run(context, { ...scope, text: '练一道题' }, async () => {
        const made = await tools.execute('learning.library', {
          action: 'cloze', language: 'en', documentId: 'book', quote: sentence, answer: 'until',
        }, context);
        if (!made.ok) return made;
        return ok(output);
      });
    const check = (userAnswer: string) => tools.execute('learning.check_cloze', { userAnswer }, context);
    const reply = (text: string, submitted = text) =>
      studyTurns.run(context, { ...scope, text }, async () => {
        const result = await check(submitted);
        return result.ok ? ok(JSON.stringify(result.value)) : result;
      });
    return { tools, studyTurns, ask, check, reply };
  };
  return { db, repo, connect, save, ...connect() };
}

it('only a displayed cloze binds the next answer, survives reconnect and never grants formal credit', async () => {
  const { db, repo, ask, check, connect, studyTurns } = await fixture();
  try {
    await ask(quote, '这里先看语法。');
    expect(db.query('SELECT * FROM coach_cloze').all()).toHaveLength(0);
    expect((await ask()).ok).toBe(true);
    expect((await check('until')).ok).toBe(false);
    const next = connect();
    await next.studyTurns.run(context, { ...scope, text: '接着练什么？' }, async () => {
      const advice = await next.tools.execute('learning.plan', { action: 'next' }, context);
      expect(advice).toMatchObject({ ok: true, value: { next: 'resume_cloze' } });
      expect(JSON.stringify(advice)).not.toContain('until');
      return ok('上一题还没答。');
    });
    for (const other of [{ threadId: 'other' }, { language: 'ko' as const }]) {
      await studyTurns.run(context, { ...scope, ...other, text: 'until' }, async () => {
        expect((await check('until')).ok).toBe(false);
        return ok('other');
      });
    }
    expect((await next.reply('请给提示', 'until')).ok).toBe(false);
    await next.studyTurns.run(context, { ...scope, text: '提示' }, async guide => {
      expect(guide).toContain('We waited ____ noon.');
      expect(guide).not.toContain('until');
      return ok('想想时间终点。');
    });
    const result = await next.reply('UNTIL');
    if (!result.ok) throw result.error;
    expect(JSON.parse(result.value)).toMatchObject({ matchesOriginal: true, quote, kind: 'assisted' });
    expect((await next.reply('until')).ok).toBe(false);
    expect(repo.practiceHistory(context.userId, 'en').observations).toBe(0);
    expect(db.query('SELECT * FROM coach_cloze').all()).toHaveLength(1);
  } finally { db.close(); }
});

it('a mismatch suggests a new sentence only after the interval and never accepts the same material as transfer', async () => {
  const { db, ask, reply, studyTurns, tools } = await fixture();
  try {
    await ask();
    const result = await reply('before');
    if (!result.ok) throw result.error;
    expect(JSON.parse(result.value)).toMatchObject({ matchesOriginal: false, correctAnswer: 'until', kind: 'assisted' });
    const plan = () => studyTurns.run(context, { ...scope, text: '下一步' }, async () => {
      const answer = await tools.execute('learning.plan', { action: 'next' }, context);
      return answer.ok ? ok(JSON.stringify(answer.value)) : answer;
    });
    expect(JSON.stringify(await plan())).not.toContain('review_cloze');
    db.run('UPDATE coach_cloze SET issued_at=issued_at-90000000, answered_at=answered_at-90000000');
    const due = await plan();
    if (!due.ok) throw due.error;
    expect(JSON.parse(due.value)).toMatchObject({ next: 'review_cloze', followUp: { target: 'until' } });
    expect((await ask()).ok).toBe(false);
    expect((await ask(second)).ok).toBe(true);
    const applied = await reply('until');
    if (!applied.ok) throw applied.error;
    expect(JSON.parse(applied.value)).toMatchObject({ matchesOriginal: true, changedMaterial: true, kind: 'assisted' });
    expect(JSON.stringify(await plan())).not.toContain('review_cloze');
    expect(db.query('SELECT * FROM coach_cloze').all()).toHaveLength(2);
  } finally { db.close(); }
});

it('does not grade after source revision, cancellation, arbitrary model scores or failed delivery', async () => {
  const { db, ask, reply, save, studyTurns, tools } = await fixture();
  try {
    await studyTurns.run(context, { ...scope, text: 'try' }, async () => {
      await tools.execute('learning.library', { action: 'cloze', language: 'en', documentId: 'book', quote, answer: 'until' }, context);
      return err(new BusinessError('E_TEST', 'cancelled', 'AGENT_RUNTIME'));
    });
    expect(db.query('SELECT * FROM coach_cloze').all()).toHaveLength(0);
    await ask();
    await studyTurns.run(context, { ...scope, text: 'before', active: () => false }, async () => {
      expect((await tools.execute('learning.check_cloze', { userAnswer: 'before' }, context)).ok).toBe(false);
      return ok('cancel');
    });
    expect((await tools.execute('learning.check_cloze', { userAnswer: 'before', isCorrect: true }, context)).ok).toBe(false);
    await save('Revised version.');
    await studyTurns.run(context, { ...scope, text: '提示' }, async guide => {
      expect(guide ?? '').not.toContain('We waited');
      return ok('请重新选题。');
    });
    expect((await reply('until')).ok).toBe(false);
    expect(db.query('SELECT * FROM coach_cloze WHERE answered_at IS NOT NULL').all()).toHaveLength(0);
  } finally { db.close(); }
});

it('withholds text after study lookup and strips answer spoilers before delivery', async () => {
  const { db, tools, studyTurns } = await fixture();
  try {
    let streamed = '';
    const result = await studyTurns.run(context, { ...scope, text: '来道填空', flush: text => { streamed += text; } },
      async (_, forward) => {
        const intro = '我看看你的资料。';
        if (forward?.(intro)) streamed += intro;
        await tools.execute('learning.plan', { action: 'next' }, context);
        const spoiler = '重点复习 **UNTIL**。';
        if (forward?.(spoiler)) streamed += spoiler;
        const made = await tools.execute('learning.library', {
          action: 'cloze', language: 'en', documentId: 'book', quote, answer: 'until',
        }, context);
        if (!made.ok) return made;
        const body = 'We waited ____ noon.';
        if (forward?.(body)) streamed += body;
        return ok(intro + spoiler + body);
      });
    if (!result.ok) throw result.error;
    expect(streamed).toBe(result.value);
    expect(streamed).toContain('We waited ____ noon.');
    expect(streamed).toContain('Notes');
    expect(streamed).not.toMatch(/until/i);
  } finally { db.close(); }
});

it('requires a short learner answer and never accepts grade fields from the agent', async () => {
  const { db, tools } = await fixture();
  try {
    const tool = tools.get('learning.check_cloze');
    expect(tool).toMatchObject({ name: 'learning.check_cloze', permission: 'WRITE', location: 'SERVER' });
    for (const bad of [{}, { userAnswer: ' ' }, { userAnswer: 'a'.repeat(161) }, { userAnswer: 'answer', grade: 1 }]) {
      expect(tool!.schema.safeParse(bad).success).toBe(false);
    }
  } finally { db.close(); }
});

it('resumes a Japanese cloze after reopening SQLite only for the original learner and thread', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lexdistill-cloze-'));
  const file = join(dir, 'learner.db');
  const prompt = { ...scope, language: 'ja' as const };
  const now = new Date().toISOString();
  try {
    const original = new DrizzleLearnerRepository(file);
    try {
      const tools = new ToolRegistry();
      const { studyTurns } = registerGatewayTools(tools, original);
      await original.updateLearnerProfile(context.userId, { targetLanguage: 'ja' });
      await original.saveDocument({ id: 'story', title: '旅行', userId: context.userId, language: 'ja',
        content: '駅まで歩きます。', sourceKind: 'user_import', createdAt: now, updatedAt: now });
      const question = await studyTurns.run(context, { ...prompt, text: '来道填空' }, async () => {
        const made = await tools.execute('learning.library', { action: 'cloze', language: 'ja',
          documentId: 'story', quote: '駅まで歩きます。', answer: 'まで' }, context);
        return made.ok ? ok('駅____歩きます。') : made;
      });
      expect(question.ok).toBe(true);
    } finally { original.getRawDb().close(); }

    const reopened = new DrizzleLearnerRepository(file);
    try {
      const tools = new ToolRegistry();
      const { studyTurns } = registerGatewayTools(tools, reopened);
      for (const userId of ['other', context.userId]) {
        const session = { userId, sessionId: 'new-connection' };
        await studyTurns.run(session, { ...prompt, text: 'まで' }, async guide => {
          expect(guide?.includes('駅____歩きます。') ?? false).toBe(userId === context.userId);
          const checked = await tools.execute('learning.check_cloze', { userAnswer: 'まで' }, session);
          expect(checked.ok).toBe(userId === context.userId);
          return ok('done');
        });
      }
      expect(reopened.getRawDb().query('SELECT matches_original FROM coach_cloze').all()).toEqual([{ matches_original: 1 }]);
    } finally { reopened.getRawDb().close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('offers recognition after a miss and requires fresh unaided recall after a correct choice', async () => {
  const { db, tools, ask, reply, studyTurns, save, connect } = await fixture();
  const later = () => db.run('UPDATE coach_cloze SET issued_at=issued_at-90000000, answered_at=answered_at-90000000');
  const plan = () => studyTurns.run(context, { ...scope, text: '复习' }, async () => {
    const advice = await tools.execute('learning.plan', { action: 'next' }, context);
    return advice.ok ? ok(JSON.stringify(advice.value)) : advice;
  });
  try {
    await ask();
    await reply('before');
    later();
    expect((await plan())).toMatchObject({ ok: true, value: expect.stringContaining('"format":"choice"') });
    const choice = { action: 'choice', language: 'en', documentId: 'book', quote: second, answer: 'until' };
    for (const distractors of [['UNTIL','near'], ['near','ＮＥＡＲ'], ['near'], ['A','near'], ['near','bad\nline']]) {
      expect((await tools.execute('learning.library', { ...choice, distractors }, context)).ok).toBe(false);
    }
    const question = await studyTurns.run(context, { ...scope, text: '选择题' }, async () => {
      const res = await tools.execute('learning.library', { ...choice, distractors: ['during','since'] }, context);
      if (!res.ok) return res;
      return ok('答案是 until。Read ____ sunset.');
    });
    if (!question.ok) throw question.error;
    expect(question.value).not.toContain('答案是');
    expect(question.value).toContain('Read ____ sunset.');
    for (const option of ['during', 'since', 'until']) expect(question.value.split(option)).toHaveLength(2);
    const key = /([A-C])\. until/u.exec(question.value)?.[1];
    if (!key) throw new Error('No option for target');
    const next = connect();
    await next.studyTurns.run(context, { ...scope, text: '提示' }, async guide => {
      expect(guide).toContain(key + '. until');
      return ok('hint');
    });
    const checked = await next.reply(key.toLowerCase());
    if (!checked.ok) throw checked.error;
    expect(JSON.parse(checked.value)).toMatchObject({ matchesOriginal: true, format: 'choice', revisitAt: expect.any(String) });
    later();
    expect(await plan()).toMatchObject({ value: expect.stringContaining('"format":"cloze"') });
    const fresh = 'They spoke until dawn.';
    await save([quote, second, fresh].join(' '));
    await ask(fresh);
    const done = await reply('until');
    if (!done.ok) throw done.error;
    const receipt = JSON.parse(done.value);
    expect(receipt).toMatchObject({ matchesOriginal: true, format: 'cloze', nextStrategy: 'maintenance',
      effect: { state: 'first_match', tested: 1, matched: 1 } });
    const future = await plan();
    if (!future.ok) throw future.error;
    expect(JSON.parse(future.value).outlook.upcoming[0]).toMatchObject({ dueAt: receipt.revisitAt, strategy: 'maintenance', effect: receipt.effect });
    expect(future.value).not.toContain('review_cloze');
  } finally { db.close(); }
});

it('limits online discovery to an active turn, known topics and a closed input schema', async () => {
  const { db, tools } = await fixture();
  try {
    const news = tools.get('learning.news');
    expect(news).toMatchObject({ name: 'learning.news', location: 'SERVER', permission: 'READ' });
    const request = { language: 'en', topic: 'world' };
    expect(news!.schema.safeParse(request).success).toBe(true);
    for (const extra of [{ url: 'https://example.org' }, { topic: 'other' }, { query: 'private' }]) {
      expect(news!.schema.safeParse({ ...request, ...extra }).success).toBe(false);
    }
    expect((await tools.execute('learning.news', request, context)).ok).toBe(false);
  } finally { db.close(); }
});

it('keeps the same option letters on repeated previews within a single turn', async () => {
  const { db, studyTurns, tools } = await fixture();
  try {
    const result = await studyTurns.run(context, { ...scope, text: '出一道选择题' }, async () => {
      const make = () => tools.execute('learning.library', {
        action: 'choice', language: 'en', documentId: 'book', quote,
        answer: 'until', distractors: ['during','since'],
      }, context);
      const original = await make();
      if (!original.ok) throw original.error;
      for (let i = 0; i < 16; i++) expect(await make()).toEqual(original);
      return ok('We waited ____ noon.');
    });
    expect(result.ok).toBe(true);
    expect(db.query('SELECT id FROM coach_cloze').all()).toHaveLength(1);
  } finally { db.close(); }
});

it('prepares a fresh, whole example only on request and waits for actual delivery and a direct response', async () => {
  const { db, repo, tools, studyTurns, ask, reply, save } = await fixture();
  const next = (prepare: boolean) => tools.execute('learning.plan', { action: 'next', prepare }, context);
  const plan = (prepare: boolean) => studyTurns.run(context, { ...scope, text: '带我复习' }, async () => {
    const result = await next(prepare);
    return result.ok ? ok(JSON.stringify(result.value)) : result;
  });
  try {
    await ask();
    await reply('before');
    await save(quote + ' We waited until noon! Not untilled soil. ' + second);
    const early = await plan(true);
    if (!early.ok) throw early.error;
    expect(JSON.parse(early.value).prepared?.kind).not.toBe('review');
    db.run('UPDATE coach_cloze SET issued_at=issued_at-90000000, answered_at=answered_at-90000000');
    expect(JSON.stringify(await next(true))).not.toContain(second);
    expect(JSON.stringify(await plan(false))).not.toContain(second);
    const preview = await plan(true);
    if (!preview.ok) throw preview.error;
    const prepared = JSON.parse(preview.value).prepared;
    expect(prepared).toMatchObject({ kind: 'review', documentId: 'book', quote: second, answer: 'until', format: 'choice' });
    expect(db.query('SELECT count(*) AS n FROM coach_cloze').get()).toEqual({ n: 1 });
    const made = await studyTurns.run(context, { ...scope, text: '继续' }, async () => {
      const item = await tools.execute('learning.library', { action: prepared.format, language: 'en',
        quote: prepared.quote, documentId: prepared.documentId, answer: prepared.answer, distractors: ['after', 'during'] }, context);
      if (!item.ok) return item;
      return ok((item.value as { exercise: { content: string } }).exercise.content);
    });
    if (!made.ok) throw made.error;
    expect(made.value).toContain('Read ____ sunset.');
    const pending = await plan(true);
    if (!pending.ok) throw pending.error;
    expect(JSON.parse(pending.value).next).toBe('resume_cloze');
    expect(pending.value).not.toContain('until');
    const checked = await reply('until');
    if (!checked.ok) throw checked.error;
    expect(JSON.parse(checked.value)).toMatchObject({ changedMaterial: true, nextStrategy: 'recall', matchesOriginal: true,
      effect: { state: 'unverified', tested: 0, matched: 0 } });
    expect(repo.practiceHistory(context.userId, 'en').observations).toBe(0);
  } finally { db.close(); }
});

it('prevents auto-preparation from issuing the old target early while keeping explicit drills available', async () => {
  const { db, ask, reply, studyTurns, tools } = await fixture();
  try {
    await ask();
    await reply('until');
    await studyTurns.run(context, { ...scope, text: '带练' }, async () => {
      const plan = await tools.execute('learning.plan', { action: 'next', prepare: true }, context);
      expect(plan.ok).toBe(true);
      const early = await tools.execute('learning.library', {
        action: 'cloze', language: 'en', documentId: 'book', quote: second, answer: 'until',
      }, context);
      expect(early.ok).toBe(false);
      return ok('现在还不到复习时间。');
    });
    expect((await ask(second)).ok).toBe(true);
  } finally { db.close(); }
});

it('rechecks a prepared preview at delivery after the source changes', async () => {
  const { db, tools, studyTurns, ask, reply, save } = await fixture();
  try {
    await ask();
    await reply('until');
    db.run('UPDATE coach_cloze SET issued_at=issued_at-90000000, answered_at=answered_at-90000000');
    const attempt = studyTurns.run(context, { ...scope, text: '复习' }, async () => {
      const plan = await tools.execute('learning.plan', { action: 'next', prepare: true }, context);
      expect(plan).toMatchObject({ ok: true, value: { prepared: { quote: second } } });
      const candidate = await tools.execute('learning.library', {
        action: 'cloze', language: 'en', documentId: 'book', quote: second, answer: 'until',
      }, context);
      if (!candidate.ok) throw candidate.error;
      await save('Changed.');
      return ok('Read ____ sunset.');
    });
    await expect(attempt).rejects.toThrow('学习语种或原文已变更');
    expect(db.query('SELECT count(*) AS n FROM coach_cloze').get()).toEqual({ n: 1 });
  } finally { db.close(); }
});
