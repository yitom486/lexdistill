import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线草稿隔离档案和语种，校验写入回执、重试和浏览器路径', async () => {
  if (process.env['LEX_DRAFTS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_DRAFTS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const stamp = '2026-12-20T00:00:00.000Z';
  const word = { id: 'w', userId, language: 'en', termKey: 'orchard\u0001', headword: 'orchard',
    meanings: ['果园'], partOfSpeech: 'noun', source: 'import', sourceRef: 'book/a',
    kind: 'word', cardType: 'VOCABULARY', status: 'pending', editedFields: ['meanings'],
    createdAt: stamp, updatedAt: stamp };
  const sentence = { ...word, id: 's', termKey: 'Take a seat.\u0001', headword: 'Take a seat.', meanings: ['请坐。'],
    source: 'agent', kind: 'sentence', cardType: 'SENTENCE', editedFields: [] };
  const page = { userId, language: 'en', drafts: [word, sentence] };
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  let receipt: unknown;
  let queueReads = 0;
  const http: string[] = [];
  let reply: unknown = { ...page, userId: 'other' };
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(args.language ?? 'en');
    if (name === 'local_change_card_draft' || name === 'local_propose_card_drafts') {
      writes.push(args);
      if (receipt instanceof Error) throw receipt;
      return receipt;
    }
    if (name === 'local_review_page') queueReads++;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_card_drafts') { reads.push(args); return reply; }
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
      return Response.json({ drafts: [{ id: 'remote', headword: '在线草稿', source: 'import' }] });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('生词草稿');
    await wait('生词草稿读取失败');
    expect(doc.body.textContent).not.toContain('orchard');
    expect(doc.body.textContent).not.toContain('暂无待确认');
    reply = page;
    await click('重新读取');
    await wait('待确认生词（2）');
    expect(reads).toEqual([{ language: 'en' }, { language: 'en' }]);
    for (const label of ['orchard', '果园', '导入', '已改', '句子', '请坐。', 'AI 助手']) {
      expect(doc.body.textContent).toContain(label);
    }
    const button = (label: string) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    expect(button('修改草稿')).not.toBeNull();
    const press = async (label: string) => act(async () => button(label)!.click());
    await press('修改草稿');
    expect(button('接受草稿并入库：orchard')?.disabled ?? true).toBe(true);
    const field = doc.querySelector<HTMLInputElement>('input[aria-label="草稿释义"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!;
      set.call(field, '花园；园林');
      field.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    const updated = { ...word, meanings: ['花园', '园林'], updatedAt: '2026-12-20T00:00:01.000Z' };
    receipt = { ...updated, userId: 'other' };
    await click('保存修改');
    await wait('草稿回执与本次操作不符');
    expect(writes[0]).toEqual({ request: { draftId: word.id, language: 'en', expectedUpdatedAt: stamp,
      action: 'edit', patch: { meanings: updated.meanings } } });
    expect(field.value).toBe('花园；园林');
    receipt = updated;
    reply = { ...page, drafts: [updated, sentence] };
    await click('保存修改');
    await wait('花园；园林');
    receipt = new Error('模拟存储失败');
    await press('接受草稿并入库：orchard');
    await wait('模拟存储失败');
    expect(doc.body.textContent).toContain('orchard');
    const accepted = { ...updated, status: 'accepted', updatedAt: '2026-12-20T00:00:02.000Z' };
    receipt = accepted;
    await press('接受草稿并入库：orchard');
    await wait('草稿回执与本次操作不符');
    receipt = { ...accepted, flashcardId: 'card' };
    reply = { ...page, drafts: [sentence] };
    await press('接受草稿并入库：orchard');
    await wait('待确认生词（1）');
    expect(writes.at(-1)).toEqual({ request: { draftId: word.id, language: 'en',
      expectedUpdatedAt: updated.updatedAt, action: 'accept' } });
    expect(queueReads).toBeGreaterThan(1);
    receipt = { ...sentence, status: 'dismissed', updatedAt: updated.updatedAt };
    reply = { ...page, drafts: [] };
    await press('丢弃草稿：Take a seat.');
    await wait('暂无待确认的生词或句子');
    expect(writes.at(-1)).toEqual({ request: { draftId: sentence.id, language: 'en',
      expectedUpdatedAt: stamp, action: 'dismiss' } });
    const { QUERY_KEYS } = await import('../../queries/query-keys.js');
    const refresh = () => act(async () => client.invalidateQueries({ queryKey: QUERY_KEYS.DRAFTS }));
    reply = page;
    await refresh();
    await wait('orchard');
    for (const change of [{ language: 'ko' }, { drafts: null }, { drafts: [word,word] },
      ...[{ language: 'ko' }, { userId: 'other' }, { status: 'dismissed' }, { status: 'accepted' },
        { id: '' }, { meanings: null }, { kind: 'other' }, { updatedAt: 'bad' }]
        .map(fields => ({ drafts: [{ ...word, headword: '不应显示', ...fields }] }))]) {
      reply = { ...page, ...change };
      await refresh();
      await wait('显示上次读取的草稿');
      expect(button('修改草稿')).toBeNull();
      expect(doc.body.textContent).toContain('orchard');
      expect(doc.body.textContent).not.toContain('不应显示');
    }
    reply = { userId, language: 'ko', drafts: [] };
    await click('韩语');
    await wait('TOPIK');
    await click('生词草稿');
    await wait('暂无待确认的生词或句子');
    expect(doc.body.textContent).not.toContain('orchard');
    expect(reads.at(-1)).toEqual({ language: 'ko' });
    expect(http).toEqual([]);
    await render(null);
    const { CardDraftWorkbench } = await import('../../components/CardDraftWorkbench.js');
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const profile = { ...useUserProfileStore.getState().profile, targetLanguage: 'en' as const };
    useUserProfileStore.setState({ profile });
    reply = page;
    await render(<CardDraftWorkbench />);
    // A stale offline result can render immediately. Wait for the successful refetch before editing.
    await wait('入库');
    expect(doc.body.textContent).not.toContain('显示上次读取的草稿');
    expect(doc.querySelector('button[aria-label="接受草稿并入库：orchard"]')).not.toBeNull();
    expect(http).toEqual([]);
    await render(null);
    const { useProposeCardDraftMutation } = await import('../../queries/flashcards-drafts.js');
    const proposal = { language: 'en', headword: sentence.headword, meanings: sentence.meanings,
      kind: 'sentence', cardType: 'SENTENCE', sourceRef: 'book/a', source: 'import' } as const;
    function Propose() {
      const mutation = useProposeCardDraftMutation();
      return <button onClick={() => mutation.mutate({ drafts: [proposal] })}>
        提议{mutation.error?.message ?? (mutation.data && '新增' + mutation.data.length)}
      </button>;
    }
    await render(<Propose />);
    receipt = [{ ...sentence, language: 'ko', source: 'import' }];
    await click('提议');
    await wait('草稿回执与本次操作不符');
    receipt = [{ ...sentence, source: 'import' }];
    await click('提议');
    await wait('新增1');
    expect(writes.at(-1)).toEqual({ drafts: [proposal] });
    receipt = [{ ...sentence, source: 'import', cardType: 'VOCABULARY' }];
    await click('提议');
    await wait('草稿回执与本次操作不符');
    receipt = [];
    await click('提议');
    await wait('新增0');
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    useUserProfileStore.setState({ profile: { ...profile, userId: 'other' } });
    await render(<CardDraftWorkbench />);
    await wait('在线草稿');
    expect(http[0]).toContain('/api/flashcards/drafts/other?lang=en');
    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    useUserProfileStore.setState({ profile });
    await render(<CardDraftWorkbench />);
    await wait('在线草稿');
    expect(http[1]).toContain('/api/flashcards/drafts/student_web_01?lang=en');
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
