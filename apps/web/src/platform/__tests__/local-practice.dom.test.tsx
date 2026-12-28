import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('练习队列隔离档案、语种和集合，只按有效回执刷新本地卡片', async () => {
  if (process.env['LEX_PRACTICE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PRACTICE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const collection = { id: 'first', title: '英语练习', intent: 'quiz', createdAt: '2026-12-20T00:00:00.000Z' };
  const item = { id: 'a', collectionId: 'first', sortOrder: 0, skillIds: [],
    question: { content: 'Walk', prompt: 'Question', correctAnswer: 'A', explanation: '', testedSkillId: 'en' } };
  const http: string[] = [];
  const writes: unknown[] = [];
  let queueReads = 0;
  let invalid = 'list';
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko'; collectionId?: string } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(args.language ?? 'en');
    if (name === 'local_review_page') {
      queueReads++;
      return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    }
    if (name === 'local_practice_collections') return {
      userId: invalid === 'list' ? 'foreign' : userId, language: args.language,
      collections: args.language === 'en' ? [collection, { ...collection, id: 'empty', title: '空集' }] : [],
    };
    if (name === 'local_practice_items') return { ...args, userId, items: args.collectionId === 'empty' ? [] :
      [{ ...item, collectionId: invalid === 'items' ? 'wrong' : 'first' }] };
    if (name === 'local_practice_to_cards') {
      writes.push(args);
      return { ...args, userId, createdCount: 1, cardIds: ['card_pq_a'], skippedItemIds: [],
        itemIds: invalid === 'write' ? ['wrong'] : ['a'] };
    }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 100 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string) => {
    const button = [...doc.querySelectorAll('button')].find(b => b.textContent?.startsWith(text));
    expect(button, text).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => {
      http.push(String(url));
      if (String(url).endsWith('/to-cards')) return Response.json({ createdCount: 1, cardIds: ['remote'], skippedItemIds: [] });
      return Response.json(String(url).endsWith('/items') ? [item] : [{ ...collection, title: '在线集合' }]);
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const { PracticeQueueToCardsPanel } = await import('../../components/PracticeQueueToCardsPanel.js');
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('练习队列');
    await wait('练习集合读取失败');
    expect(doc.body.textContent).not.toContain('英语练习');
    invalid = 'items';
    await click('重新读取');
    await wait('练习条目读取失败');
    expect(doc.body.textContent).not.toContain('Walk');
    invalid = 'write';
    await click('重新读取');
    await wait('Walk');
    await click('全选本集合');
    await click('空集');
    await wait('该集合暂无条目');
    await click('英语练习');
    await wait('Walk');
    expect(doc.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
    await click('全选本集合');
    const before = queueReads;
    await click('转入复习');
    await wait('转卡回执');
    expect(queueReads).toBe(before);
    invalid = '';
    await click('转入复习');
    await wait('已转入 1 张');
    expect(queueReads).toBeGreaterThan(before);
    expect(writes).toEqual(Array(2).fill({language:'en',collectionId:'first',itemIds:['a']}));
    await click('日语');
    await wait('这个语种还没有卡片');
    await click('练习队列');
    await wait('暂无练习队列');
    expect(doc.body.textContent).not.toContain('Walk');
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    useUserProfileStore.setState({ profile: { ...progressFixture('ko').profile, userId: 'other' } });
    await render(<PracticeQueueToCardsPanel />);
    await wait('在线集合');
    await wait('Walk');
    await click('全选本集合');
    await click('转入复习');
    await wait('已转入 1 张');
    expect(http[0]).toContain('/collections/other?lang=ko');
    expect(http.some(p => p.endsWith('/collections/other/first/items'))).toBe(true);
    expect(http.some(p => p.endsWith('/items/other/to-cards'))).toBe(true);
    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    useUserProfileStore.setState({ profile: progressFixture('en').profile });
    await render(<PracticeQueueToCardsPanel />);
    await wait('在线集合');
    await wait('Walk');
    expect(http.some(p => p.includes('/collections/student_web_01?lang=en'))).toBe(true);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    await client.cancelQueries();
    client.clear();
    // TanStack batches subscriber callbacks in the next task. Drain it before removing window.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    dom.teardown();
  }
}, 20000);
