import { expect, it } from 'bun:test';
import { ToolRegistry } from '@lexdistill/tool-core';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerGatewayTools } from '../transport/tools/register-tools.js';

const owner = { sessionId: 'coach', userId: 'student', referenceOnly: true };

async function study(run: (tools: ToolRegistry, repo: DrizzleLearnerRepository) => Promise<void>) {
  const repo = new DrizzleLearnerRepository(':memory:');
  const tools = new ToolRegistry();
  try {
    registerGatewayTools(tools, repo);
    await repo.updateLearnerProfile(owner.userId, { targetLanguage: 'en' });
    await run(tools, repo);
  } finally { repo.getRawDb().close(); }
}

it('uses independent practice evidence, preserves the daily slot and hides unseen items and opening tokens', () =>
  study(async (tools, repo) => {
    const next = () => tools.execute('learning.plan', { action: 'next' }, owner);
    expect(await next()).toMatchObject({ ok: true, value: { next: 'diagnose', language: 'en' } });
    const session = repo.assessment(owner.userId, 'en');
    const file = { format: 'json' as const, rights: 'original' as const, url: null, label: 'Examples',
      text: JSON.stringify(Array.from({ length: 7 }, (_, i) => ({
        id: 'item' + i, language: 'en', skillId: 'en.reading.inference', type: 'choice', level: 'B1',
        passage: 'Private passage ' + i, prompt: 'Unseen question ' + i, options: ['Morning', 'Evening'],
        answer: 'A', explanation: 'Private explanation',
      }))) };
    session.commit(file, session.preview(file).token);
    const origins = session.library().items.map(item => item.origins[0]!.id);
    const submit = async (start: number, assistance: 'declared-solo' | 'assisted') => {
      const paper = session.open({ origins: origins.slice(start, start + 3), mode: 'practice', requestId: 'manual-' + start });
      await session.answer(paper.id, { answers: ['B','A','B'], assistance, revision: 0 }, 'submit');
    };
    await submit(0, 'assisted');
    expect(await next()).toMatchObject({ ok: true, value: { next: 'diagnose' } });
    await submit(3, 'declared-solo');
    const result = await next();
    expect(result).toMatchObject({ ok: true, value: { next: 'find_material', daily: {
      status: 'short', skillId: 'en.reading.inference', available: 1, recent: { correct: 1, total: 3 },
    } } });
    expect(JSON.stringify(result)).not.toMatch(/Private|Unseen|Evening|token|originId|userId/);
    expect(session.list()).toHaveLength(2);
    expect((await tools.execute('learning.plan', { action: 'next', language: 'ko' }, owner)).ok).toBe(false);
  }));

it('prevents cross-owner document reads and never dumps full books in the tool catalog', () =>
  study(async (tools, repo) => {
    const now = new Date().toISOString();
    for (const userId of [owner.userId, 'other']) {
      await repo.saveDocument({ userId, id: userId, title: 'Book', language: 'en', sourceKind: 'user_import',
        content: 'Unnecessary full text', astJson: 'Private AST', createdAt: now, updatedAt: now });
    }
    const read = (documentId: string) => tools.execute('learning.library', { action: 'get_document_slice', documentId }, owner);
    expect((await read('other')).ok).toBe(false);
    expect(await read(owner.userId)).toMatchObject({ ok: true, value: { slice: 'Unnecessary full text' } });
    const list = await tools.execute('learning.library', { action: 'list_documents' }, owner);
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toMatch(/Unnecessary|Private AST|userId/);
  }));

it('keeps automatic exercise previews read-only even when collect is requested', () =>
  study(async tools => {
    expect(tools.get('learning.content')?.schema.safeParse({ action: 'generate_quiz', collect: true }).success).toBe(false);
    const result = await tools.execute('learning.content', { action: 'generate_quiz', language: 'en', collect: true }, owner);
    expect(result.ok).toBe(false);
  }));

for (const [language, quote, answer] of [
  ['en', 'We stayed until sunset.', 'until'],
  ['ja', '駅までバスで行きます。', 'まで'],
  ['ko', '학교까지 걸어가요.', '까지'],
] as const) {
  it(`retrieves a bounded ${language} passage and checks the exact source before creating a cloze`, () =>
    study(async (tools, repo) => {
      const now = new Date().toISOString();
      const book = { userId: owner.userId, id: 'book', title: 'Notebook', language, sourceKind: 'user_import' as const,
        content: 'x'.repeat(12000) + quote, createdAt: now, updatedAt: now };
      await repo.saveDocument(book);
      await repo.saveDocument({ ...book, userId: 'other', id: 'private' });
      await repo.saveDocument({ ...book, language: language === 'en' ? 'ja' : 'en', id: 'different' });
      const library = (args: object) => tools.execute('learning.library', { language, ...args }, owner);
      const found = await library({ action: 'search', query: answer });
      expect(found).toMatchObject({ ok: true, value: { matches: [{ documentId: 'book', excerpt: expect.stringContaining(quote) }] } });
      expect(JSON.stringify(found).length).toBeLessThan(1100);
      const point = { action: 'discover', documentId: 'book', quote, query: answer };
      expect(await library(point)).toMatchObject({ value: {
        evidence: { focus: answer, quote, source: { documentId: 'book', title: 'Notebook' } }, points: [],
      } });
      for (const changed of [{ query: 'not-in-quote' }, { quote: 'invented ' + quote }, { documentId: 'private' }]) {
        expect((await library({ ...point, ...changed })).ok).toBe(false);
      }
      const cloze = { action: 'cloze', documentId: 'book', quote, answer };
      const exercise = await library(cloze);
      expect(exercise).toMatchObject({ ok: true, value: { exercise: { content: quote.replace(answer, '____'), correctAnswer: answer } } });
      for (const invalid of [{ documentId: 'private' }, { quote: 'forged ' + quote }, { answer: 'invented' }]) {
        expect((await library({ ...cloze, ...invalid })).ok).toBe(false);
      }
      await repo.saveDocument({ ...book, content: 'revised' });
      expect((await library(cloze)).ok).toBe(false);
    }));
}

it('retrieves structured lessons with their source and omits printed solutions', () =>
  study(async (tools, repo) => {
    const scope = { userId: owner.userId, documentId: 'textbook', chapterId: 'lesson' };
    const seed = await repo.seedTextbookTocSkeleton({ userId: owner.userId, documentId: scope.documentId,
      title: 'Learning notes', language: 'ja', entries: [
        { id: scope.chapterId, title: '第1課', level: 'lesson', startPage: 1 },
      ] });
    if (!seed.ok) throw seed.error;
    for (const [kind, data] of [
      ['articles', { items: [{ text: '学校まで歩きました。' }] }],
      ['sentences', { items: [{ text: '公園まで行きましょう。' }] }],
      ['grammar', { items: [{ title: 'まで', explanation: '表示终点。' }] }],
      ['exercises', { items: [{ type: 'FILL_BLANK', prompt: '駅____', answer: 'まで', difficultyTier: 1, difficultyReason: '常用助词', explanation: 'hidden key' }] }],
    ] as const) {
      const written = await repo.writeTextbookContent(scope, kind, data);
      if (!written.ok) throw written.error;
    }
    const read = (query: string) => tools.execute('learning.library', { action: 'search', query, language: 'ja' }, owner);
    const points = await tools.execute('learning.library', { action: 'discover', language: 'ja', query: 'まで' }, owner);
    expect(points).toMatchObject({ ok: true, value: { points: [
      { title: 'まで', explanation: '表示终点。', chapterId: 'lesson', documentId: 'textbook',
        examples: expect.arrayContaining([expect.objectContaining({ quote: '公園まで行きましょう。' })]) },
    ] } });
    expect(JSON.stringify(points)).not.toContain('hidden key');
    const found = await read('まで');
    expect(found).toMatchObject({ ok: true, value: { matches: [
      { kind: 'article', chapterId: 'lesson' }, { kind: 'knowledge', chapterId: 'lesson' },
      { kind: 'sentence', chapterId: 'lesson' },
    ] } });
    const page = (offset: number) => tools.execute('learning.library', {
      action: 'search', language: 'ja', query: 'まで', limit: 2, offset,
    }, owner);
    expect(await page(0)).toMatchObject({ value: { nextOffset: 2, matches: [{ kind: 'article' }, { kind: 'knowledge' }] } });
    expect(await page(2)).toMatchObject({ value: { nextOffset: null, matches: [{ kind: 'sentence' }] } });
    expect(await read('%')).toMatchObject({ ok: true, value: { matches: [] } });
    expect(await read('hidden key')).toMatchObject({ ok: true, value: { matches: [] } });
    expect(await tools.execute('learning.library', {
      action: 'cloze', language: 'ja', documentId: scope.documentId, quote: '公園まで行きましょう。', answer: 'まで',
    }, owner)).toMatchObject({ ok: true, value: { exercise: { content: '公園____行きましょう。',
      source: { chapterId: 'lesson', kind: 'sentence' } } } });
  }));

it('rejects repeated, missing and context-free answers and distinguishes public courses', () =>
  study(async (tools, repo) => {
    const now = new Date().toISOString();
    const quote = 'Only now, only here.';
    await repo.saveDocument({ id: 'shared', userId: 'system', language: 'en', sourceKind: 'curriculum_textbook',
      title: 'Shared course', content: quote, createdAt: now, updatedAt: now });
    const exercise = (answer: string) => tools.execute('learning.library', {
      action: 'cloze', language: 'en', documentId: 'shared', quote, answer,
    }, owner);
    expect((await exercise('now')).ok).toBe(true);
    for (const answer of ['only', 'Only', 'today', quote, '.']) expect((await exercise(answer)).ok).toBe(false);
    expect((await tools.execute('learning.library', {
      action: 'get_document_slice', documentId: 'shared', end: 2001,
    }, owner)).ok).toBe(false);
  }));

it('returns a failed evidence read instead of a fabricated diagnosis', () =>
  study(async (tools, repo) => {
    repo.countDueCards = async () => { throw new Error('broken storage'); };
    expect((await tools.execute('learning.plan', { action: 'next' }, owner)).ok).toBe(false);
  }));
