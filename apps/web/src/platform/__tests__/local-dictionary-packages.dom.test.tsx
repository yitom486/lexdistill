import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('本机离线保存词典设置，校验回执、刷新查词并保持浏览器 PATCH 路径', async () => {
  if (process.env['LEX_PACKAGES_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PACKAGES_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const manifest = {
    id: 'test', language: 'en', provider: 'Example', version: '1', sourceUrl: 'https://example.org',
    licenseName: 'CC', licenseUrl: 'https://example.org/license', attribution: 'Example', description: 'Test',
    installMode: 'on_demand', installerReady: true,
  };
  const installed = { ...manifest, installed: true, installedAt: '2026-01-01T00:00:00Z', entryCount: 0, enabled: false, priority: 999 };
  const available = { ...manifest, id: 'other', installed: false };
  let reply: unknown = { packages: [{ ...installed, enabled: undefined }] };
  const custom: unknown[] = [];
  const lookups: unknown[] = [];
  const result = {
    language: 'en', query: 'read', kind: 'direct',
    entries: [{ id: 'test:1', language: 'en', headword: 'Reader', sourceLabel: 'Sample',
      licenseNote: 'Test license', meanings: ['读者'], frequency: 0 }],
  };
  let lookup: unknown = { ...result, query: 'stale' };
  const requests: unknown[] = [];
  const http: string[] = [];
  const edits: unknown[] = [];
  const collections: unknown[] = [];
  const card = { id: 'card', type: 'VOCABULARY', language: 'en', userId: 'student_web_01',
    front: 'Reader', back: '读者', tags: [], vocabularyId: 'v', sourceEntryId: 'test:1',
    fsrs: { state: 'NEW', difficulty: 0, stability: 0, reps: 0, lapses: 0, dueAt: new Date().toISOString() } };
  const marks: unknown[] = [];
  const marked = { userId: card.userId, language: card.language, cardId: card.id, studiedAt: '2026-12-19T00:00:00.000Z' };
  let markReply: unknown = new Error('未收到讲透回执');
  let queueReads = 0;
  let saved: unknown = { id: installed.id, enabled: true, priority: 999 };
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') {
      queueReads++;
      return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    }
    if (name === 'local_mark_card_studied') {
      marks.push(args);
      if (markReply instanceof Error) throw markReply;
      return markReply;
    }
    if (name === 'local_collect_dictionary_entry') {
      collections.push(args);
      if (collections.length === 1) throw new Error('未收到收藏回执');
      if (collections.length === 2) return { entryId: 'test:1', created: true, card: { ...card, userId: 'wrong' } };
      if (collections.length === 3) return { entryId: 'test:1', created: true, card: { ...card, language: 'ja' } };
      if (collections.length === 4) return { entryId: 'wrong', created: true, card };
      return { entryId: 'test:1', created: false, card };
    }
    if (name === 'local_update_dictionary_source') {
      edits.push(args);
      if (saved instanceof Error) throw saved;
      return saved;
    }
    if (name === 'platform_pick_file') return '/fixtures/example.zip';
    if (name === 'local_import_dictionary') { custom.push(args); return null; }
    if (name === 'local_dictionary_lookup') { lookups.push(args); return lookup; }
    if (name === 'local_dictionary_packages') { requests.push(args); return reply; }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const ready = async (text: string) => {
    const find = () => [...doc.querySelectorAll('button')].find(b => !b.disabled && b.textContent?.startsWith(text));
    for (let i = 0; i < 120 && !find(); i++) await act(async () => { await Bun.sleep(10); });
    const button = find();
    expect(button).toBeDefined();
    return button!;
  };
  const click = async (text: string) => {
    const button = await ready(text);
    await act(async () => button.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async (url, init) => {
      http.push(`${init?.method} ${new URL(String(url), 'http://localhost').pathname} ${init?.body}`);
      if (init?.method !== 'PATCH') return Response.json(reply);
      reply = { packages: [{ ...installed, enabled: true }] };
      return Response.json({ id: installed.id, enabled: true, priority: installed.priority });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<LocalReview />);
    await wait('这个语种还没有卡片');
    await click('词典包');
    await wait('词典包状态读取失败');
    expect(doc.body.textContent).not.toContain('Example');
    reply = { packages: [installed, available] };
    await click('重新读取');
    await wait('优先级 999');
    expect(doc.body.textContent).toContain('0 条');
    expect(doc.body.textContent).toContain('已禁用');
    expect(doc.body.textContent).toContain('未安装');
    const panel = doc.querySelector('[aria-label="离线词典包"]')!;
    expect([...panel.querySelectorAll('button')].some(b => b.textContent === '安装')).toBe(true);
    expect(panel.textContent).toContain('自备 Yomitan');
    const languages = panel.querySelector('[aria-label="自备词典语种"]')!;
    const choices = [...languages.querySelectorAll('button')];
    expect(choices.map(b => b.textContent)).toEqual(['英语', '日语', '韩语']);
    const selected = () => choices.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
    expect(selected()).toEqual(['英语']);
    await act(async () => {
      choices[0]!.focus();
      choices[0]!.dispatchEvent(new dom.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(doc.activeElement).toBe(choices[1]!);
    await act(async () => choices[2]!.click());
    await act(async () => choices[2]!.click());
    expect(selected()).toEqual(['韩语']);
    const install = panel.querySelector<HTMLButtonElement>('button[aria-label="选择自备词典 zip 安装"]')!;
    expect(install.disabled).toBe(true);
    await act(async () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => install.click());
    await wait('自备词典安装回执与请求不符');
    expect(custom).toEqual([{ language: 'ko', source: { filePath: '/fixtures/example.zip' } }]);
    expect(panel.querySelector<HTMLButtonElement>('button[aria-label="优先查词排序"]')?.disabled).toBe(true);
    const filter = { queryKey: ['learner', 'dictionary', 'packages'] };
    for (const packages of [[], [installed, installed], [{ ...available, priority: 1 }],
      [{ ...installed, entryCount: -1 }], [{ ...installed, priority: 1000 }], [{ ...installed, installedAt: 'bad' }]]) {
      reply = { packages };
      await act(async () => client.invalidateQueries(filter));
      expect(client.getQueryCache().findAll(filter).some(q => q.state.status === 'error')).toBe(true);
      await wait('词典包状态可能不是最新');
      expect(doc.body.textContent).toContain('优先级 999');
    }
    expect([...panel.querySelectorAll('button')].find(b => b.textContent === '已禁用')?.disabled).toBe(true);
    reply = { packages: [installed, available] };
    await click('重新读取');
    await ready('已禁用');
    const search = async (value: string, lang = 'en') => {
      const input = doc.querySelector<HTMLInputElement>(`#dictionary-${lang}`);
      expect(input).not.toBeNull();
      await act(async () => {
        const win = dom.dom.window;
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input!.dispatchEvent(new win.Event('input', { bubbles: true }));
      });
      await click('查询');
    };
    await search('  read  ');
    await wait('本机查词失败');
    expect(doc.body.textContent).not.toContain('读者');
    expect(lookups).toEqual([{ language: 'en', query: 'read' }]);
    lookup = { ...result, entries: [{ ...result.entries[0], language: 'ja' }] };
    await click('重试查词');
    await ready('重试查词');
    expect(lookups).toHaveLength(2);
    expect(doc.body.textContent).not.toContain('读者');
    lookup = result;
    await click('重试查词');
    await wait('读者');
    await wait('直接匹配结果');
    expect(doc.body.textContent).toContain('Test license');
    expect(doc.body.textContent).toContain('#0');
    const priorReads = queueReads;
    await click('加入生词本');
    await wait('未收到收藏回执');
    for (let attempt = 0; attempt < 3; attempt++) {
      await click('加入生词本');
      await wait('收藏回执与当前请求不符');
    }
    expect(queueReads).toBe(priorReads);
    await click('加入生词本');
    await wait('已在生词本中');
    expect(queueReads).toBeGreaterThan(priorReads);
    expect(collections).toHaveLength(5);
    expect(collections[0]).toEqual({ request: { language: 'en', entryId: 'test:1', requestId: expect.any(String) } });
    for (const args of collections) expect(args).toEqual(collections[0]);
    expect(marks).toHaveLength(0);
    const beforeMark = queueReads;
    await click('我已学懂');
    await wait('未收到讲透回执');
    for (const invalid of [{ userId: 'wrong' }, { language: 'ja' }, { cardId: 'wrong' }, { studiedAt: 'bad' }]) {
      markReply = { ...marked, ...invalid };
      await click('我已学懂');
      await wait('讲透回执与当前请求不符');
    }
    expect(queueReads).toBe(beforeMark);
    markReply = marked;
    await click('我已学懂');
    await wait('已讲透');
    expect(queueReads).toBeGreaterThan(beforeMark);
    expect(marks).toHaveLength(6);
    for (const args of marks) expect(args).toEqual({ language: 'en', cardId: card.id });
    expect(collections).toHaveLength(5);
    const note = '「running」还原为「run」（现在分词·动词）';
    lookup = { ...result, query: 'running', kind: 'inflection', entries: [
      { ...result.entries[0], headword: 'run', meanings: ['跑步'], inflectionNote: note },
    ] };
    await search('running');
    await wait('词形还原结果');
    await wait('跑步');
    expect(doc.body.textContent).toContain(note);
    lookup = { ...result, kind: 'fullText', query: '读者' };
    await search('读者');
    await wait('「读者」的全文搜索结果');
    expect(doc.body.textContent).toContain('Reader');
    expect(doc.body.textContent).not.toContain(note);
    for (const invalid of [
      { kind: 'external' }, { kind: 'none' }, { kind: 'inflection' },
      { kind: 'fullText', entries: [{ ...result.entries[0], inflectionNote: note }] },
      { kind: 'fullText', entries: Array.from({ length: 21 }, (_, i) => ({ ...result.entries[0], id: String(i) })) },
    ]) {
      lookup = { ...result, query: '读者', ...invalid };
      await search('读者');
      await wait('词典回执与当前查询不符');
      expect(doc.body.textContent).not.toContain('Reader');
    }
    lookup = { language: 'en', query: 'unknown', kind: 'none', entries: [] };
    await search('unknown');
    await wait('没有找到可用词条');
    expect(doc.body.textContent).not.toContain('读者');
    expect(doc.body.textContent).not.toContain(note);
    await search('x'.repeat(65));
    await wait('最多 64');
    expect(lookups).toHaveLength(11);
    await click('日语');
    await wait('JLPT N3');
    expect(doc.body.textContent).not.toContain('最多 64');
    await click('词典包');
    lookup = { language: 'ja', query: '本', kind: 'none', entries: [] };
    await search('本', 'ja');
    await wait('没有找到可用词条');
    expect(lookups.at(-1)).toEqual({ language: 'ja', query: '本' });
    saved = new Error('词典设置已变更');
    await click('已禁用');
    await wait('词典设置已变更');
    expect(edits[0]).toEqual({ edit: { id: 'test', expected: { enabled: false, priority: 999 }, enabled: true } });
    saved = { id: 'wrong', enabled: true, priority: 999 };
    await click('已禁用');
    await wait('词典设置回执与当前操作不符');
    const reads = lookups.length;
    saved = { id: 'test', enabled: true, priority: 999 };
    reply = { packages: [{ ...installed, enabled: true }] };
    lookup = { ...result, language: 'ja', query: '本', entries: [{ ...result.entries[0], language: 'ja', headword: '日本' }] };
    await click('已禁用');
    await wait('已启用');
    await wait('日本');
    expect(lookups.length).toBeGreaterThan(reads);
    expect(edits).toHaveLength(3);
    expect(http).toEqual([]);
    await render(null);
    const { useDictionaryEntryActions } = await import('../../components/dictionary/useDictionaryEntryActions.js');
    const { usePreferencesStore } = await import('../../stores/usePreferencesStore.js');
    usePreferencesStore.setState({ soundEffectsEnabled: false });
    function StudyAction() {
      const actions = useDictionaryEntryActions('en');
      return <button disabled={actions.studyPending} onClick={() => actions.studyCompleteEntry('test:1')}>讲透入库</button>;
    }
    await render(<StudyAction />);
    markReply = new Error('标记失败');
    await click('讲透入库');
    await ready('讲透入库');
    expect(marks).toHaveLength(7);
    markReply = marked;
    await click('讲透入库');
    await ready('讲透入库');
    expect(marks).toHaveLength(8);
    expect(collections).toHaveLength(6);
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    reply = { packages: [{ ...installed, priority: 2 }] };
    const { SettingsDictionarySection } = await import('../../components/settings/SettingsDictionarySection.js');
    await render(<SettingsDictionarySection active isConnected />);
    await wait('优先级 2');
    saved = { id: 'test', enabled: false, priority: 3 };
    reply = { packages: [{ ...installed, priority: 3 }] };
    await click('↑');
    await wait('优先级 3');
    expect(edits.at(-1)).toEqual({ edit: { id: 'test', expected: { enabled: false, priority: 2 }, priority: 3 } });
    expect(http).toEqual([]);
    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    reply = { packages: [installed] };
    await render(<SettingsDictionarySection active isConnected />);
    await click('已禁用');
    await wait('已启用');
    expect(http[0]).toContain('/api/dictionary/packages ');
    expect(http).toHaveLength(3);
    expect(http[1]).toEndWith('PATCH /api/dictionary/packages/test {"enabled":true}');
    const { useMarkCardStudiedMutation } = await import('../../queries/cards-mistakes-questions.js');
    function BrowserStudy() {
      const mark = useMarkCardStudiedMutation('en');
      return <button onClick={() => mark.mutate('card')}>{mark.isSuccess ? '标记成功' : '标记卡片'}</button>;
    }
    reply = { cardId: 'card', studiedAt: marked.studiedAt };
    await render(<BrowserStudy />);
    await click('标记卡片');
    await wait('标记成功');
    expect(http[3]).toContain('POST /api/cards/student_web_01/card/studied');
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
