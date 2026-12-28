import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('本机 Anki 设置和无音频推送不走 HTTP，回执必须匹配卡片', async () => {
  if (process.env['LEX_ANKI_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_ANKI_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  let endpoint = 'http://127.0.0.1:8765';
  let enabled = false;
  let connected = false;
  let broken = true;
  const pushes: unknown[] = [];
  const http: string[] = [];
  const card = { id: 'first', type: 'VOCABULARY', userId: 'student_web_01', language: 'en', front: 'water', back: '水', tags: [],
    fsrs: { state: 'NEW', stability: 0, difficulty: 0, reps: 0, lapses: 0, dueAt: new Date().toISOString() } };
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture('en');
    if (name === 'local_review_page') return { cards: [card], total: 1, dueCount: 1, nextDueAtMs: null };
    if (name === 'local_anki_status') return { enabled, endpoint, connected, ankiVersion: broken || connected ? 6 : null };
    if (name === 'local_save_anki_settings') {
      const patch = args['patch'] as { enabled?: boolean; endpoint?: string };
      enabled = patch.enabled ?? enabled;
      endpoint = patch.endpoint ?? endpoint;
      return { enabled, endpoint };
    }
    if (name === 'local_push_anki') {
      pushes.push(args);
      return { cardId: pushes.length === 1 ? 'other' : 'first', noteId: 22, deckName: 'LexDistill', modelName: 'LexDistill Basic',
        formatId: 'study-basic', audioStored: false, audioSkippedReason: '未请求语音合成' };
    }
    return false;
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => {
      http.push(String(url));
      return Response.json({ enabled: false, connected: false, endpoint, ankiVersion: null });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('water');
    await click('Anki 设置');
    await see('状态未知');
    broken = false;
    await see('读取失败，点击重试');
    await click('读取失败，点击重试');
    await see('推送已关闭');
    const input = doc.querySelector<HTMLInputElement>('input[aria-label="AnkiConnect 地址"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'http://localhost:17777');
      input.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    await click('保存地址');
    await wait(() => endpoint === 'http://localhost:17777' && !input.disabled);
    await act(async () => doc.querySelector<HTMLElement>('[aria-label="推送到 Anki 开关"]')!.click());
    await see('本机 Anki 未连接');
    expect(doc.body.textContent).not.toContain('推送当前卡片');
    connected = true;
    await click('重新检测');
    await see('已连接 v6');
    await click('推送当前卡片（无音频）');
    await see('推送回执');
    expect(doc.body.textContent).not.toContain('已推送到');
    await click('推送当前卡片（无音频）');
    await see('已推送到 Anki「LexDistill」');
    expect(pushes).toEqual([{ request: { cardId: 'first' } }, { request: { cardId: 'first' } }]);
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    const { useAnkiStatusQuery } = await import('../../queries/anki-queries.js');
    function Browser() {
      const status = useAnkiStatusQuery();
      return <div>{status.isSuccess && '浏览器已读取'}</div>;
    }
    await render(<Browser />);
    await see('浏览器已读取');
    expect(http.some(path => path.endsWith('/api/flashcards/anki/status'))).toBe(true);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
