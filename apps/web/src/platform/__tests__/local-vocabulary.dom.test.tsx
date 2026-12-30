import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线词汇库校验来源、复习卡和档案，保留旧数据及浏览器路径', async () => {
  if (process.env['LEX_VOCAB_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_VOCAB_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const scope = { documentId: 'book', chapterId: 'first' };
  const source = { ...scope, textbookVocabularyId: 'row', bookTitle: '课本', chapterTitle: '第一课', meaning: '饮用水',
    examples: [{ text: 'Drink water.' }] };
  const word = { id: 'v', language: 'en', word: 'water', reading: '', meaning: '水', level: null, collected: true,
    cardId: 'card', learning: { source: 'AI', explanation: '已保存的讲解' }, sources: [source] };
  const second = { ...source, textbookVocabularyId: 'second', chapterId: 'two', chapterTitle: '第二课',
    meaning: '给植物浇水', examples: [{ text: 'Water the plants.' }] };
  const page = { userId, language: 'en', scope: {}, entries: [{ ...word, sources: [source, second] }] };
  let reply: unknown = { ...page, userId: 'other' };
  const reads: unknown[] = [];
  const http: string[] = [];
  const writes: unknown[] = [];
  let receipt: unknown;
  let queueCard: unknown;
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return queueCard
      ? { cards: [queueCard], total: 1, dueCount: 1, nextDueAtMs: null }
      : { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_collect_vocabulary') {
      writes.push(args);
      if (receipt instanceof Error) throw receipt;
      return receipt;
    }
    if (name === 'local_vocabulary') { reads.push(args); return reply; }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string) => {
    const button = [...doc.querySelectorAll('button')].find(b => b.textContent?.startsWith(text));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => {
      http.push(String(url));
      return Response.json([{ ...word, word: '在线词汇' }]);
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<LocalReview />);
    await wait('这个语种还没有卡片');
    await click('词汇库');
    await wait('词汇读取失败');
    expect(doc.body.textContent).not.toContain('water');
    reply = page;
    await click('重试加载');
    await wait('已加入复习');
    expect(reads).toEqual([{ language: 'en', scope: {} }, { language: 'en', scope: {} }]);
    await click('water');
    await wait('Drink water.');
    expect(doc.body.textContent).toContain('已保存的讲解');
    expect(doc.body.textContent).toContain('课本 · 第一课');
    expect(doc.querySelector('button[aria-label^="朗读"]')).toBeNull();
    expect(doc.body.textContent).not.toContain('问 AI');
    expect([...doc.querySelectorAll('button')].some(b => b.textContent?.includes('加入复习'))).toBe(false);
    await wait('Water the plants.');
    const choose = async (label: string, title: string) => {
      await act(async () => doc.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
      const option = [...doc.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === title);
      await act(async () => option!.focus());
      await act(async () => option!.click());
    };
    await choose('筛选词汇教材', '课本');
    await choose('筛选词汇章节', '第一课');
    expect(doc.body.textContent).toContain('Drink water.');
    expect(doc.body.textContent).not.toContain('Water the plants.');
    expect(doc.body.textContent).not.toContain('给植物浇水');
    const { QUERY_KEYS } = await import('../../queries/query-keys.js');
    const refresh = () => act(async () => client.invalidateQueries({ queryKey: QUERY_KEYS.VOCABULARY }));
    for (const invalid of [{ language: 'ko' }, { scope }, { entries: [word, word] },
      ...[{ language: 'ko' }, { cardId: undefined }, { collected: false }, { sources: [source, source] },
        { sources: [{ ...source, textbookVocabularyId: '' }] }].map(change => ({ entries: [{ ...word, ...change }] }))]) {
      reply = { ...page, ...invalid };
      await refresh();
      await wait('显示上次读取的词汇');
      expect(doc.body.textContent).toContain('water');
    }
    const available = { ...word, cardId: undefined, collected: false, sources: [source, second] };
    reply = { ...page, entries: [available] };
    await refresh();
    await choose('筛选词汇章节', '第二课');
    await wait('Water the plants.');
    const add = () => [...doc.querySelectorAll('button')].find(b => b.textContent === '加入复习');
    expect(add()).toBeDefined();
    const card = { id: 'card', userId, language: 'en', vocabularyId: 'v', type: 'VOCABULARY', front: 'water',
      back: '给植物浇水', tags: ['教材生词'], examples: second.examples,
      fsrs: { state: 'NEW', stability: 0, difficulty: 0, reps: 0, lapses: 0, dueAt: '2026-01-01T00:00:00.000Z' } };
    const selected = { ...scope, chapterId: 'two' };
    const result = { created: true, scope: selected, card };
    const previousReads = reads.length;
    receipt = new Error('本机学习库暂时不可写');
    await click('加入复习');
    await wait('本机学习库暂时不可写');
    expect(writes).toEqual([{ request: { language: 'en', vocabularyId: 'v', scope: selected } }]);
    for (const invalid of [{ ...result, scope }, { ...result, created: undefined },
      ...[{ userId: 'other' }, { language: 'ko' }, { vocabularyId: 'wrong' }, { type: 'GRAMMAR' },
        { id: '' }, { fsrs: { ...card.fsrs, dueAt: 'bad' } }].map(change => ({ ...result, card: { ...card, ...change } }))]) {
      receipt = invalid;
      await click('加入复习');
      await wait('收藏回执与当前请求不符');
      expect(add()?.disabled).toBe(false);
      expect(doc.body.textContent).not.toContain('已加入复习');
    }
    expect(reads.length).toBe(previousReads);
    receipt = result;
    reply = page;
    queueCard = card;
    await click('加入复习');
    await wait('已加入复习');
    await wait('待复习 1 / 共 1 张');
    expect(add()).toBeUndefined();
    expect(doc.body.textContent).not.toContain('收藏回执与当前请求不符');
    expect(reads.length).toBe(previousReads + 1);
    expect(writes).toHaveLength(10);
    expect(http).toEqual([]);
    queueCard = undefined;
    reply = { userId, language: 'ko', scope: {}, entries: [] };
    await click('韩语');
    await wait('TOPIK');
    await click('词汇库');
    await wait('暂无词汇');
    expect(doc.body.textContent).not.toContain('water');
    expect(reads.at(-1)).toEqual({ language: 'ko', scope: {} });
    await render(null);
    const { useVocabularyQuery } = await import('../../queries/vocabulary.js');
    function Consumer() {
      const query = useVocabularyQuery('en', scope);
      return <p>{query.isError ? '范围错误' : query.data?.[0]?.word}</p>;
    }
    reply = { ...page, scope, entries: [{ ...word, sources: [{ ...source, chapterId: 'other' }] }] };
    await render(<Consumer />);
    await wait('范围错误');
    expect(reads.at(-1)).toEqual({ language: 'en', scope });
    for (const sources of [[], [{ ...source, documentId: 'other' }]]) {
      reply = { ...page, scope, entries: [{ ...word, sources }] };
      await refresh();
      await wait('范围错误');
    }
    reply = { ...page, scope, entries: [{ ...word, learning: { source: 'invalid' } }] };
    await refresh();
    await wait('water');
    expect(http).toEqual([]);
    const activeKey = [...QUERY_KEYS.VOCABULARY, userId, 'en', scope.documentId, scope.chapterId, 'local'];
    expect(client.getQueryData(activeKey) !== undefined).toBe(true);
    await render(null);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(client.getQueryState(activeKey) === undefined).toBe(true);
    onlineManager.setOnline(true);
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const profile = useUserProfileStore.getState().profile;
    useUserProfileStore.setState({ profile: { ...profile, userId: 'other' } });
    await render(<Consumer />);
    await wait('在线词汇');
    expect(http[0]).toContain('/api/vocabulary/other?lang=en&documentId=book&chapterId=first');
    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    useUserProfileStore.setState({ profile });
    await render(<Consumer />);
    await wait('在线词汇');
    expect(http[1]).toContain('/api/vocabulary/student_web_01?lang=en');
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
