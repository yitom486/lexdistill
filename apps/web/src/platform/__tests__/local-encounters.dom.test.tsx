import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('相遇词离线读取隔离语种、拒绝坏回执，本地和完整模式回填后重读', async () => {
  if (process.env['LEX_TERMS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_TERMS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const stamp = '2026-02-01T00:00:00Z';
  const makeTerm = (i: number, language = 'ja') => ({
    userId, language, termKey: 'key-' + i, headword: '単語' + i, exposureCount: i === 16 ? 9 : 1,
    lookupCount: 1, readCount: 0, status: 'new', firstSeenAt: stamp, lastSeenAt: stamp,
  });
  const terms = Array.from({ length: 17 }, (_, i) => makeTerm(i));
  const requests: unknown[] = [];
  const http: string[] = [];
  let bad = true;
  let filled = false;
  let rejectFill = true;
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_backfill_encounters') {
      if (rejectFill) return { userId, language: 'ja', terms: 1, occurrences: 1 };
      filled = true;
      return { userId, language, terms: 1, occurrences: 1 };
    }
    if (name === 'local_encountered_terms') {
      requests.push(args);
      if (bad) return { userId, language, terms: [{ ...terms[0], userId: 'foreign' }] };
      return { userId, language, terms: language === 'ja' ? terms : filled ? [makeTerm(99, language)] : [] };
    }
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
    globalThis.fetch = (async (url, init) => {
      http.push((init?.method ?? 'GET') + ' ' + url);
      filled = true;
      return Response.json({ terms: 1, occurrences: 1 });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const { EncounteredTermsHeat } = await import('../../components/EncounteredTermsHeat.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('日语');
    await wait('JLPT N3');
    await click('相遇词');
    await wait('相遇词读取失败');
    expect(doc.body.textContent).not.toContain('単語');
    bad = false;
    await click('重试');
    await wait('展开全部 17 个词');
    const labels = () => [...doc.querySelectorAll('[title*="相遇 "]')].map(t => t.textContent);
    expect(labels()).toHaveLength(16);
    expect(labels().slice(0, 3)).toEqual(['単語16×9', '単語0×1', '単語1×1']);
    expect(doc.querySelector('button[title*="相遇 "]')).toBeNull();
    await click('展开全部');
    expect(labels()).toHaveLength(17);
    bad = true;
    await act(async () => client.invalidateQueries({ queryKey: ['learner', 'dictionary'] }));
    await wait('相遇词可能不是最新');
    expect(labels()).toHaveLength(17);
    bad = false;
    await click('韩语');
    await wait('TOPIK');
    await click('相遇词');
    await wait('还没有相遇词');
    expect(labels()).toHaveLength(0);
    await click('从查词历史点亮');
    await wait('回填回执');
    expect(labels()).toHaveLength(0);
    expect(http).toEqual([]);
    expect(requests).toEqual(['ja', 'ja', 'ja', 'ko'].map(language => ({ language, limit: 50 })));
    rejectFill = false;
    await click('从查词历史点亮');
    await wait('単語99');
    expect(requests.at(-1)).toEqual({ language: 'ko', limit: 50 });
    filled = false;
    onlineManager.setOnline(true);
    await render(<EncounteredTermsHeat language="en" />);
    await wait('从查词历史点亮');
    await click('从查词历史点亮');
    await wait('単語99');
    expect(http).toEqual([]);
    expect(requests.at(-1)).toEqual({ language: 'en', limit: 50 });
    await render(null);
    filled = false;
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    useUserProfileStore.setState({ profile: { ...useUserProfileStore.getState().profile, userId: 'other' } });
    globalThis.fetch = (async (url, init) => {
      http.push((init?.method ?? 'GET') + ' ' + url);
      if (init?.method === 'POST') { filled = true; return Response.json({terms:1,occurrences:1}); }
      return Response.json(filled ? [{...makeTerm(99, 'en'),userId:'other'}] : []);
    }) as typeof fetch;
    await render(<EncounteredTermsHeat language="en" />);
    await wait('从查词历史点亮');
    await click('从查词历史点亮');
    await wait('単語99');
    expect(http).toContainEqual(expect.stringMatching(/POST .*\/api\/encountered-terms\/other\/backfill\?lang=en$/));
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
