import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('最近查词按预览语种离线读取，坏回执可重试，完整词典保留快捷查询', async () => {
  if (process.env['LEX_HISTORY_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_HISTORY_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const item = { query: '約束', hitCount: 0, createdAt: '2026-01-01T00:00:00Z' };
  const page = { userId, language: 'ja', items: [item] };
  let reply: unknown = { ...page, userId: 'other' };
  const requests: unknown[] = [];
  const http: string[] = [];
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_dictionary_history') { requests.push(args); return reply; }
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
    let failed = true;
    globalThis.fetch = (async url => {
      http.push(String(url));
      return failed ? new Response('', { status: 503 }) : Response.json([{ ...item, query: '약속' }]);
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('日语');
    await wait('JLPT N3');
    await click('最近查词');
    await wait('查词记录读取失败');
    expect(doc.body.textContent).not.toContain('約束');
    reply = page;
    await click('重试');
    await wait('約束');
    expect(doc.body.textContent).toContain('0 条结果');
    expect(doc.querySelector('button[title*="最近查过"]')).toBeNull();
    const filter = { queryKey: ['learner', 'dictionary', 'history'] };
    for (const invalid of [{ ...page, language: 'ko', items: [] }, { ...page, items: [item, item] },
      { ...page, items: [{ ...item, hitCount: -1 }] }, { ...page, items: [{ ...item, createdAt: 'bad' }] },
      { ...page, items: Array.from({ length: 9 }, (_, i) => ({ ...item, query: String(i) })) }]) {
      reply = invalid;
      await act(async () => client.invalidateQueries(filter));
      expect(client.getQueryCache().findAll(filter).some(q => q.state.status === 'error')).toBe(true);
      await wait('查词记录可能不是最新');
      expect(doc.body.textContent).toContain('約束');
    }
    reply = { userId, language: 'ko', items: [] };
    await click('韩语');
    await wait('TOPIK');
    await click('最近查词');
    await wait('暂无查词记录');
    expect(doc.body.textContent).not.toContain('約束');
    expect(requests.at(-1)).toEqual({ language: 'ko', limit: 8 });
    expect(http).toEqual([]);

    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    onlineManager.setOnline(true);
    const { RecentSearches } = await import('../../components/dictionary/RecentSearches.js');
    const selected: string[] = [];
    await render(<RecentSearches language="ko" onSelect={query => selected.push(query)} />);
    await wait('查词记录读取失败');
    failed = false;
    await click('重试');
    await wait('약속');
    await click('약속');
    expect(selected).toEqual(['약속']);
    expect(http).toHaveLength(2);
    expect(http[1]).toContain('/api/dictionary/history/student_web_01?lang=ko&limit=8');
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
