import { expect, it } from 'bun:test';
import { ToolRegistry } from '@lexdistill/tool-core';
import { ok, err, BusinessError } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerGatewayTools } from '../transport/tools/register-tools.js';
import { newsSentence } from '../modules/library/study-exercise.js';
import { LearningNewsTool } from '../transport/tools/learning-news-tool.js';

const ctx = { userId: 'reader', sessionId: 'session' };
const prompt = { language: 'ko' as const, threadId: 'thread', text: '新闻题', active: () => true };
const query = { language: 'ko' as const, topic: 'world' };
const quote = '학교까지 걸어가요.';

async function fixture() {
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'ko' });
  const tools = new ToolRegistry();
  const { studyTurns } = registerGatewayTools(tools, repo);
  return { db: repo.getRawDb(), tools, studyTurns };
}

it('binds news evidence to one turn and keeps only the issued quote and attribution', async () => {
  const { db, tools, studyTurns } = await fixture();
  try {
    let requests = 0;
    const news = new LearningNewsTool(studyTurns, async (feeds, options) => {
      requests++;
      expect(feeds[0]?.language).toBe('KO');
      expect(options?.signal?.aborted).toBe(false);
      const item = { title: '여행', description: quote + '\n' + ' unused-text'.repeat(90), link: 'https://example.org' };
      return ok({ feed: feeds[0]!, items: Array.from({ length: 10 }, () => item) });
    });
    let newsRef = '';
    const make = (extra: object = {}) => tools.execute('learning.library',
      { action: 'cloze', language: 'ko', quote, answer: '까지', newsRef, ...extra }, ctx);
    const result = await studyTurns.run(ctx, prompt, async () => {
      await expect(news.execute({ ...query, language: 'ja' }, ctx)).rejects.toThrow();
      const batch = await news.execute(query, ctx);
      expect(batch.value.matches).toHaveLength(5);
      expect(batch.value.matches[0]?.excerpt).toHaveLength(540);
      newsRef = batch.value.matches[0]!.newsRef;
      expect((await make({ quote: '허위 ' + quote })).ok).toBe(false);
      expect((await make({ documentId: 'book' })).ok).toBe(false);
      expect(await make({ action: 'discover', query: '까지' })).toMatchObject({
        ok: true, value: { evidence: { focus: '까지', quote, source: { kind: 'news' } } },
      });
      expect(await make({ action: 'discover', query: '까지', quote: undefined })).toMatchObject({
        ok: true, value: { evidence: { focus: '까지', quote, source: { kind: 'news' } } },
      });
      expect(await make({ quote: undefined })).toMatchObject({ ok: true, value: { exercise: { content: '학교____ 걸어가요.' } } });
      expect((await make({ quote: undefined, answer: 'not-present' })).ok).toBe(false);
      await news.execute(query, ctx);
      await expect(news.execute(query, ctx)).rejects.toThrow();
      expect(requests).toBe(2);
      expect((await make()).ok).toBe(true);
      return ok('학교____ 걸어가요.');
    });
    expect(result).toMatchObject({ ok: true, value: expect.stringContaining('여행') });
    expect((await make()).ok).toBe(false);
    await studyTurns.run(ctx, { ...prompt, text: '까지' }, async () => {
      expect((await make()).ok).toBe(false);
      const checked = await tools.execute('learning.check_cloze', { userAnswer: '까지' }, ctx);
      expect(checked).toMatchObject({ ok: true, value: { matchesOriginal: true } });
      return ok('checked');
    });
    const rows = db.query('SELECT * FROM coach_cloze').all();
    expect(rows).toMatchObject([{ document_id: null, quote, matches_original: 1 }]);
    expect(JSON.stringify(rows)).not.toContain('unused-text');
    expect(db.query('SELECT id FROM documents WHERE user_id=?').all(ctx.userId)).toHaveLength(0);
  } finally { db.close(); }
});

it('propagates network failure and abort without issuing material', async () => {
  const { db, studyTurns } = await fixture();
  try {
    const controller = new AbortController();
    await studyTurns.run(ctx, prompt, async () => {
      const broken = new LearningNewsTool(studyTurns, async () => err(new BusinessError('E_NETWORK', 'offline', 'NETWORK')));
      await expect(broken.execute(query, ctx)).rejects.toThrow();
      const cancelled = new LearningNewsTool(studyTurns, async (feeds, options) => {
        controller.abort();
        expect(options?.signal?.aborted).toBe(true);
        return ok({ feed: feeds[0]!, items: [{ title: 'late', description: quote, link: '' }] });
      });
      await expect(cancelled.execute(query, { ...ctx, signal: controller.signal })).rejects.toThrow();
      return ok('offline');
    });
    expect(db.query('SELECT id FROM coach_cloze').all()).toHaveLength(0);
  } finally { db.close(); }
});

it('refuses ambiguous or overlong news sentences, keeping exact punctuation', () => {
  expect(newsSentence('ja', '駅まで歩く。学校まで走る。', 'まで')).toBeUndefined();
  expect(newsSentence('en', 'We left. They worked until noon!', 'until')).toBe('They worked until noon!');
  expect(newsSentence('ko', quote + ' unused-text'.repeat(90), '까지')).toBeUndefined();
});
