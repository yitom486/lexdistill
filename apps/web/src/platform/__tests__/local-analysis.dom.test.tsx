import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('学情分析隔离离线与完整模式，读取失败可重试，只有主动刷新才请求模型', async () => {
  if (process.env['LEX_ANALYSIS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_ANALYSIS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const http: URL[] = [];
  const requests: unknown[] = [];
  const suggestion = { kind: 'WEAKNESS', skillId: 'jp.grammar', title: '攻克薄弱项 · 助词', detail: '复习助词例句' };
  const empty = '暂无紧急任务，可探索新内容或查词学新词。';
  function report(language: string) {
    return {userId, language, source: 'local-rules', generatedAt: new Date().toISOString(),
      summary: language === 'ja' ? suggestion.title : empty, suggestions: language === 'ja' ? [suggestion] : []};
  }
  const invalid = [
    {userId:'other'}, {language:'en'}, {source:'cached'}, {source:'ai'}, {model:'wrong'},
    {generatedAt:'bad'}, {summary:''}, {suggestions:undefined}, {suggestions:Array(6).fill(suggestion)},
    {suggestions:[{...suggestion,skillId:'en.grammar'}]}, {suggestions:[{...suggestion,detail:''}]},
  ];
  let patch: object = invalid[0]!;
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_analysis') {
      requests.push(args);
      return { ...report(language), ...patch };
    }
    throw new Error(name);
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string, selector = 'button') => {
    const button = Array.from(doc.querySelectorAll<HTMLButtonElement>(selector)).find(b => b.textContent?.startsWith(text));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), 'http://localhost');
      http.push(url);
      const language = url.searchParams.get('lang') ?? '';
      return Response.json(url.searchParams.get('refresh') === '1'
        ? { ...report(language), summary:'模型结果', source:'ai' }
        : { ...report(language), userId:'other', summary:'其他档案报告' });
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable:true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const { LearningAnalysisPanel } = await import('../../components/LearningAnalysisPanel.js');
    const { usePreferencesStore } = await import('../../stores/usePreferencesStore.js');
    usePreferencesStore.getState().setCoachScope('ja', { runtimeId:'codex-native', modelId:'selected-model' });
    const render = (ui:React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    const offline = <GatewayStartup><p>完整应用</p></GatewayStartup>;
    await render(offline);
    await wait('这个语种还没有卡片');
    await click('日语');
    await wait('JLPT N3');
    await click('学习分析');
    await wait('学习分析读取失败');
    const analysis = {queryKey:['learner','analysis']};
    for (const bad of invalid.slice(1)) {
      patch = bad;
      await act(async () => client.resetQueries(analysis));
      await wait('学习分析读取失败');
      expect(doc.body.textContent).not.toContain(suggestion.detail);
    }
    patch = {};
    await click('重新读取分析');
    await wait(suggestion.detail);
    expect(doc.body.textContent).toContain('本地规则建议');
    expect(doc.body.textContent).not.toContain('发送学习统计');
    patch = {language:'ko'};
    await act(async () => client.invalidateQueries(analysis));
    await wait('分析可能不是最新');
    expect(doc.body.textContent).toContain(suggestion.detail);
    patch = {};
    await click('韩语');
    await wait('TOPIK');
    await click('学习分析');
    await wait(empty);
    expect(doc.body.textContent?.split(empty)).toHaveLength(2);
    expect(doc.body.textContent).not.toContain(suggestion.detail);
    expect(requests).toEqual([...Array(invalid.length + 2).fill({language:'ja'}),{language:'ko'}]);
    expect(http).toEqual([]);

    // Both modes use the same query client, but only a deliberate action can show a model report.
    await render(null);
    onlineManager.setOnline(true);
    await render(<LearningAnalysisPanel userId={userId} language="ja" />);
    await wait(suggestion.detail);
    expect(http).toEqual([]);
    await click('发送学习统计给 AI 分析');
    await wait('模型结果');
    expect(http).toHaveLength(1);
    expect(http[0]?.pathname).toBe('/api/learning/analysis/'+userId);
    expect(Object.fromEntries(http[0]!.searchParams)).toEqual({
      lang:'ja',refresh:'1',runtimeId:'codex-native',model:'selected-model',
    });
    patch = {source:'ai'};
    await render(<LearningAnalysisPanel userId={userId} language="ja" offline />);
    await wait('分析可能不是最新');
    expect(doc.body.textContent).toContain(suggestion.detail);
    expect(doc.body.textContent).not.toContain('模型结果');
    expect(doc.body.textContent).not.toContain('发送学习统计');
    expect(http).toHaveLength(1);
    await render(<LearningAnalysisPanel userId="other" language="en" />);
    await wait('其他档案报告');
    expect(http[1]?.pathname).toBe('/api/learning/analysis/other');
    expect(http[1]?.searchParams.get('lang')).toBe('en');
    expect(http[1]?.searchParams.has('refresh')).toBe(false);
  } finally {
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
