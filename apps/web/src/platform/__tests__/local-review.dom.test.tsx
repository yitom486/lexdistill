import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('离线启动、评分失败重读与按语种复习全程不访问 HTTP', async () => {
  if (process.env['LEX_LOCAL_REVIEW_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_LOCAL_REVIEW_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const client = new QueryClient();
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const doc = dom.dom.window.document;
  const calls: string[] = [];
  let grades = 0;
  let saved = false;
  let replaced = false;
  const now = Date.now();
  const fsrs = { state: 'NEW', stability: 0, difficulty: 0, reps: 0, lapses: 0, dueAt: new Date(now).toISOString() };
  const card = { id: 'first', type: 'VOCABULARY', userId: 'student_web_01', language: 'en', front: 'water', back: '水', tags: [], fsrs };
  const invoke = async (name: string, args: { request?: { language: string }; review?: unknown } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') {
      if (args.request?.language === 'ja') return { total: 0, dueCount: 0, nextDueAtMs: null, cards: [] };
      const show = args.request?.language === 'en' && !saved;
      const active = replaced ? card : { ...card, id: 'other', front: 'rain' };
      return { total: 1, dueCount: show ? 1 : 0, nextDueAtMs: null, cards: show ? [active] : [] };
    }
    if (name === 'local_review_grade') {
      grades++;
      expect(args.review).toEqual({ cardId: card.id, userId: card.userId, rating: 'GOOD', expectedDueAt: fsrs.dueAt, expectedReps: 0 });
      if (grades === 1) throw new Error('保存失败');
      saved = true;
      return { ...fsrs, state: 'LEARNING', reps: 1, dueAt: new Date(now + 600000).toISOString() };
    }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  async function flipAndRate() {
    await wait('water');
    await act(async () => (doc.querySelector('.fsrs-card-stage') as HTMLElement).click());
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent?.includes('良好'))!.click());
  }
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => { calls.push(String(url)); return Response.error(); }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <GatewayStartup><p>完整应用</p></GatewayStartup>
    </QueryClientProvider>));
    await wait('rain');
    await act(async () => (doc.querySelector('.fsrs-card-stage') as HTMLElement).click());
    replaced = true;
    await act(async () => client.invalidateQueries({ queryKey: ['desktop', 'local-review'] }));
    await wait('water');
    expect(doc.querySelector('.fsrs-card-face')?.getAttribute('aria-hidden')).toBe('false');
    await flipAndRate();
    await wait('保存失败');
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '重新读取')!.click());
    await flipAndRate();
    await wait('当前没有到期卡片');
    const japanese = Array.from(doc.querySelectorAll<HTMLElement>('[role="tab"]')).find(b => b.textContent === '日语');
    await act(async () => japanese!.click());
    await wait('这个语种还没有卡片');
    expect(grades).toBe(2);
    expect(doc.body.textContent).not.toContain('完整应用');
    expect(calls).toEqual([]);
  } finally {
    onlineManager.setOnline(online);
    globalThis.fetch = original;
    dom.teardown();
    client.clear();
  }
}, 15000);
