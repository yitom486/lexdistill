import { expect, it, setSystemTime } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createCurriculumRoutes } from '../modules/curriculum/http/curriculum-routes.js';
import { buildReadingQuestionsFromNews, formatNewsBody } from '../modules/curriculum/application/news-reading.js';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { ReadingPassageSetSchema } from '@lexdistill/protocol';

it('keeps the original mistake through correction, restart and a separate next-day inference', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-reading-'));
  const file = join(root, 'isolated.db');
  let repo = new DrizzleLearnerRepository(file);
  const api = () => createCurriculumRoutes({ repo } as GatewayDeps);
  const post = (action: string, data: object, user = 'learner') => api().request('/api/reading/' + action + '/' + user, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const read = async () => ReadingPassageSetSchema.array().parse(await (await api().request(
    '/api/reading/sets/learner?lang=JA&origin=news')).json())[0]!;
  try {
    setSystemTime(new Date('2026-12-14T12:00Z'));
    const article = { title: '新区間の開通', link: 'https://example.org/test', description: '来春開通する予定です。', pubDate: '2026-12-14' };
    const questions = buildReadingQuestionsFromNews({ setId: 'test', language: 'JA', topic: 'world', article, publisher: 'テスト' });
    const saved = await repo.saveReadingSet('learner', {
      id: 'test', origin: 'news', sourceKind: 'rss_summary', publisher: 'テスト', title: article.title, topic: 'world',
      difficulty: 2, language: 'JA', sourceLabel: 'テスト RSS', sourceUrl: article.link, body: formatNewsBody(article, 'JA'), questions,
    });
    if (!saved.ok) throw saved.error;
    const answers = questions.map(q => q.correctAnswer);
    const wrong = { setId: 'test', round: 1, answers: [...answers.slice(0, 2), 'A'] };
    expect((await post('practice', wrong)).status).toBe(200);
    const attempt = { setId: 'test', round: 1, answer: 'C' };
    expect((await post('review', attempt)).ok).toBe(false);
    expect((await post('practice', { setId: 'test', round: 2, answers })).ok).toBe(true);
    repo.getRawDb().close();
    setSystemTime(new Date('2026-12-15T12:00Z'));
    repo = new DrizzleLearnerRepository(file);
    const set = await read();
    expect(set.body).toContain(article.pubDate);
    expect(set.sourceUrl).toBe(article.link);
    expect(set.lastAttempt?.score).toBe(3);
    expect(set.review).toMatchObject({ round: 1, selected: 'A', due: true });
    expect(set.review?.question.prompt).not.toBe(questions[2]!.prompt);
    expect((await post('review', attempt, 'other')).ok).toBe(false);
    expect((await post('review', { ...attempt, answer: 'Z' })).ok).toBe(false);
    const response = await post('review', attempt);
    expect(response.ok).toBe(true);
    expect(await (await post('review', attempt)).json()).toEqual(await response.json());
    expect((await post('review', { ...attempt, answer: 'B' })).ok).toBe(false);
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    expect((await read()).review?.result).toMatchObject({ answer: 'C', day: '2026-12-15', correct: true });
    expect(repo.getRawDb().query('SELECT sum(reading_count) AS n FROM study_activity_logs').get()).toEqual({ n: 2 });
  } finally {
    setSystemTime();
    repo.getRawDb().close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

it.skipIf(process.env['LEXDISTILL_LIVE_NEWS'] !== '1')('saves a live Japanese source, grades it and restores only the summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-live-reading-'));
  const file = join(root, 'isolated.db');
  let repo = new DrizzleLearnerRepository(file);
  const post = (action: string, body: object) => createCurriculumRoutes({ repo } as GatewayDeps).request(
    '/api/reading/' + action + '/synthetic', { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' } });
  try {
    const response = await post('generate', { origin: 'news', topic: 'world', language: 'JA' });
    expect(response.ok).toBe(true);
    const set = ReadingPassageSetSchema.parse(await response.json());
    expect(set.publisher).toMatch(/NHK/);
    expect(set.sourceUrl).toMatch(/^https:/);
    expect(set.body.includes('公開：')).toBe(true);
    expect(set.questions[2]?.focus).toBe('evidence');
    const answers = set.questions.map(q => q.correctAnswer);
    answers[2] = 'A';
    const submit = { setId: set.id, round: 1, answers };
    expect((await post('practice', submit)).ok).toBe(true);
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    const rows = await repo.listReadingSets('synthetic', 'news', 'JA');
    if (!rows.ok) throw rows.error;
    const restored = rows.value.find(row => row.id === set.id)!;
    expect(restored.sourceKind).toBe('rss_summary');
    expect(restored.sourceUrl === set.sourceUrl).toBe(true);
    expect(restored.lastAttempt?.score).toBe(2);
    expect(restored.review?.selected).toBe('A');
    if (set.sourceKind === 'full_text') expect(restored.body.length).toBeLessThan(set.body.length);
    console.info('live reading', { source: set.sourceKind, persisted: restored.sourceKind, score: restored.lastAttempt?.score });
  } finally {
    repo.getRawDb().close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
