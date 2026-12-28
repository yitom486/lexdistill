import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线词表严格校验、实时刷新、语种隔离与其他档案 HTTP 路径', async () => {
  if (process.env['LEX_WORDLISTS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_WORDLISTS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const word = { entryId: 'starter_en_water', headword: 'water', reading: 'water', meanings: ['水'], sourceLabel: '开箱词包',
    collected: false, studied: false };
  const card = { userId, language: 'en', id: 'own-card', sourceEntryId: word.entryId, type: 'VOCABULARY',
    front: 'water', back: '水', tags: [], vocabularyId: 'voc',
    fsrs: { state: 'NEW', difficulty: 0, stability: 0, reps: 0, lapses: 0, dueAt: new Date().toISOString() } };
  const group = { id: 'en-starter', title: '英语入门', subtitle: '开箱即学：点词展开学透，收进生词本', words: [word] };
  const page = { userId, language: 'en', groups: [group] };
  let reply: unknown = { ...page, userId: 'wrong' };
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const picks: unknown[] = [];
  const request = { lang: 'en', count: 10, order: 'sequential', bankId: group.id } as const;
  const pick = { bankId: group.id, requested: 10, returned: 1, skippedLocked: 0, unlockedJlptMax: null };
  const report = { userId, request, pick, words: [word], locked: null };
  let selection: unknown = { ...report, userId: 'other' };
  const http: string[] = [];
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_daily_pick') {
      picks.push(args);
      if (selection instanceof Error) throw selection;
      return selection;
    }
    if (name === 'local_wordlists') { reads.push(args); return reply; }
    if (name === 'local_collect_dictionary_entry' || name === 'local_mark_card_studied') {
      writes.push(args);
      const studied = name === 'local_mark_card_studied';
      reply = { ...page, groups: [{ ...group, words: [{ ...word, collected: true, studied, cardId: card.id }] }] };
      return studied ? { userId, language, cardId: card.id, studiedAt: '2026-12-19T00:00:00.000Z' }
        : { entryId: word.entryId, created: true, card };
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
    globalThis.fetch = (async url => {
      http.push(String(url));
      return Response.json([{ ...group, title: '在线英文词包' }]);
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('单词表');
    await wait('单词表读取失败');
    expect(doc.body.textContent).not.toContain('water');
    reply = page;
    await click('重新读取词表');
    await wait('water');
    expect(doc.body.textContent).not.toContain('点词展开');
    expect(doc.body.textContent).not.toContain('water water');
    expect(reads).toEqual([{ language: 'en' }, { language: 'en' }]);
    await click('顺序抽取');
    await wait('抽词结果与本次请求不一致');
    expect(picks).toEqual([{ request }]);
    const { postDailyPick, BankLockedError } = await import('../../queries/vocabulary.js');
    for (const invalid of [
      { request: { ...request, lang: 'ko' } }, { request: { ...request, order: 'random' } },
      { request: { ...request, courseUnitId: 'en-u-starter' } }, { pick: { ...pick, bankId: 'ko-starter' } },
      { words: [{ ...word, entryId: 'starter_ko_other' }] }, { words: [{ ...word, studied: true }] },
      { words: [word, word], pick: { ...pick, returned: 2 } }, { pick: { ...pick, returned: 0 } },
      { pick: { ...pick, unlockedJlptMax: 'N5' } }, { locked: undefined },
    ]) {
      selection = { ...report, ...invalid };
      await expect(postDailyPick(userId, request)).rejects.toThrow('抽词结果');
    }
    const jp = { ...request, lang: 'ja', bankId: 'ja-n4-core' } as const;
    selection = { userId, request: jp, pick: { ...pick, bankId: jp.bankId, returned: 0, unlockedJlptMax: 'N5' },
      locked: { requiredJlpt: 'N4', requiredMastery: 0.8, currentMastery: 0.35 }, words: [] };
    await expect(postDailyPick(userId, jp)).rejects.toBeInstanceOf(BankLockedError);
    selection = { ...report, request: { ...request, order: 'random' } };
    await click('随机抽取');
    await wait('本轮 1 词');
    expect(picks.at(-1)).toEqual({ request: { ...request, order: 'random' } });
    expect(writes).toEqual([]);
    await click('加入生词本');
    await wait('1/1 已收');
    await click('我已学懂');
    await wait('1/1 已讲透');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ language: 'en', cardId: card.id });
    expect(reads).toHaveLength(4);
    await click('查看全部');
    selection = { ...report, words: [], pick: { ...pick, returned: 0 } };
    await click('顺序抽取');
    await wait('本轮没有符合条件的词');
    await click('查看全部');
    const filter = { queryKey: ['learner', 'wordlists'] };
    for (const invalid of [{ ...page, language: 'ja' }, { ...page, groups: [] },
      { ...page, groups: [{ ...group, id: 'ko-starter' }] },
      ...[[word, word], [{ ...word, entryId: 'starter_ko_water' }], [{ ...word, studied: true }],
        [{ ...word, collected: true }], [{ ...word, studied: undefined }]]
        .map(words => ({ ...page, groups: [{ ...group, words }] }))]) {
      reply = invalid;
      await act(async () => client.invalidateQueries(filter));
      await wait('显示上次读取的词表');
      expect(doc.body.textContent).toContain('1/1 已讲透');
    }
    reply = { userId, language: 'ko', groups: [{ ...group, id: 'ko-starter', title: '韩语入门', words: [] }] };
    await click('韩语');
    await wait('TOPIK');
    await click('单词表');
    await wait('暂无内置单词');
    expect(doc.body.textContent).not.toContain('water');
    expect(reads.at(-1)).toEqual({ language: 'ko' });
    expect(http).toEqual([]);
    await render(null);
    // Opening an already collected word in the full dictionary must not add an encounter.
    const { usePreferencesStore } = await import('../../stores/usePreferencesStore.js');
    usePreferencesStore.setState({ soundEffectsEnabled: false });
    const { DictionaryLookupPanel } = await import('../../components/DictionaryLookupPanel.js');
    reply = { ...page, groups: [{ ...group, words: [{ ...word, collected: true, cardId: card.id }] }] };
    await render(<DictionaryLookupPanel language="en" title="词典" helper="查词" />);
    await wait('1/1 已收');
    await click('water');
    await click('学透了，入库开练');
    await wait('已学透');
    expect(writes.slice(2)).toEqual([{ language: 'en', cardId: card.id }]);
    await render(null);
    const { LocalWordlists } = await import('../../components/dictionary/LocalWordlists.js');
    await render(<LocalWordlists language="en" dailyGoal={0} />);
    await wait('今日设置为只复习');
    expect(doc.body.textContent).not.toContain('顺序抽取');
    await render(null);

    const { DailyWordStudyHub } = await import('../../components/daily-study/DailyWordStudyHub.js');
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const profile = useUserProfileStore.getState().profile;
    useUserProfileStore.setState({ profile: { ...profile, targetLanguage: 'en', dailyGoalNewWords: 7 } });
    selection = { ...report, request: { ...request, count: 7, order: 'random' }, pick: { ...pick, requested: 7 } };
    reply = page;
    await render(<DailyWordStudyHub language="en" onGoToReview={() => {}} />);
    await wait('英语入门');
    await click('开始学习今日 7 词');
    await wait('第 1 / 1 词');
    expect(picks.at(-1)).toEqual({ request: { ...request, count: 7, order: 'random' } });
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    const { useWordlistsQuery } = await import('../../queries/wordlists.js');
    function Consumer() {
      const query = useWordlistsQuery(undefined, 'en');
      return <p>{query.data?.[0]?.title}</p>;
    }
    useUserProfileStore.setState({ profile: { ...profile, userId: 'other' } });
    await render(<Consumer />);
    await wait('在线英文词包');
    expect(http[0]).toContain('/api/wordlists/other?lang=en');
    await render(null);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    useUserProfileStore.setState({ profile });
    await render(<Consumer />);
    await wait('在线英文词包');
    expect(http[1]).toContain('/api/wordlists/student_web_01?lang=en');
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
