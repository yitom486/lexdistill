import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线阅读隔离语种，核对错误回执后重试，隔日复测与静态栏目不访问网关', async () => {
  if (process.env['LEX_READING_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_READING_CHILD: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const http: string[] = [];
  const question = {
    id: 'q',
    prompt: 'Choose one',
    options: [
      { key: 'A', text: 'First' },
      { key: 'B', text: 'Second' },
    ],
    correctAnswer: 'B',
    explanation: 'Second is correct',
  };
  const set = {
    id: 'article',
    origin: 'ai',
    title: 'Sample article',
    topic: 'test',
    difficulty: 2,
    body: 'Sample body',
    sourceLabel: 'Example',
    questions: [question],
  };
  const input = { setId: set.id, round: 1, answers: ['A'] };
  const receipt = { ...input, score: 0, day: '2026-12-01', proficiency: 0.05 };
  const review = {
    setId: set.id,
    round: 1,
    day: receipt.day,
    index: 0,
    selected: 'A',
    question: { ...question, prompt: 'Transfer task', options: [{ key: 'B', text: 'Transfer answer' }] },
  };
  const reads: string[] = [];
  let saved = 0;
  let checked = 0;
  let lists = 0;
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const language = args['language'] === 'ko' ? 'ko' : 'ja';
    const reply = (data: unknown) => ({ userId, language, data });
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_news_topics') return [{ id: 'world', label: 'World' }];
    if (name === 'local_generation_presets')
      return [
        {
          id: 'test',
          name: 'Example',
          version: 'v1',
          promptVersion: 'p1',
          description: 'text',
          categoryCounts: { READING: 2 },
          allowedAnswerTypes: ['FILL_BLANK'],
          objective: 'reading',
        },
      ];
    if (name === 'local_generate_reading') {
      const req = args['request'] as {
        requestId: string;
        language: string;
        topic: string;
        difficulty: number;
      };
      expect(req).toMatchObject({ language: 'ko', difficulty: 2 });
      reads.push(req.requestId);
      const id = 'read_ai_' + req.requestId;
      return {
        userId,
        requestId: req.requestId,
        data: {
          ...set,
          language: reads.length === 1 ? 'JA' : 'KO',
          id,
          topic: req.topic,
          sourceKind: 'local_template',
          title: '새로운 글',
          questions: [{ ...question, id: id + '_q1' }],
        },
      };
    }
    if (name === 'local_reading_sets') {
      expect(args['origin']).toBe('ai');
      if (language === 'ko') return reply([]);
      return reply([
        {
          ...set,
          language: ++lists === 1 ? 'KO' : 'JA',
          ...(saved >= 2 && { lastAttempt: receipt, review: { ...review, due: true } }),
        },
      ]);
    }
    if (name === 'local_submit_reading') {
      expect(args).toEqual({ language: 'ja', request: input });
      return reply(++saved === 1 ? { ...receipt, round: 2 } : receipt);
    }
    if (name === 'local_review_reading') {
      expect(args).toEqual({ language: 'ja', request: { setId: set.id, round: 1, answer: 'B' } });
      return reply({ ...review, result: { day: '2026-12-02', answer: 'B', correct: ++checked !== 1 } });
    }
    throw new Error(name);
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++)
      await act(async () => {
        await Bun.sleep(12);
      });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find((el) => el.textContent?.trim().startsWith(text));
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(
      async (url: Parameters<typeof fetch>[0]) => {
        http.push(String(url));
        throw new Error('本地作答历史不应访问 Gateway');
      },
      { preconnect: original.preconnect }
    );
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) =>
      act(async () => dom.root.render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(
      <GatewayStartup>
        <p>完整应用</p>
      </GatewayStartup>
    );
    await see('这个语种还没有卡片');
    await click('阅读练习');
    await see('篇目与当前');
    expect(doc.body.textContent).not.toContain(set.title);
    await click('重新读取');
    await see(question.prompt);
    await click('AFirst');
    await click('提交本题');
    await click('完成本篇');
    await see('成绩未确认');
    await click('核对并完成本篇');
    await see('隔日复测');
    await click('Transfer answer');
    await see('复测未确认保存');
    await click('Transfer answer');
    await see('独立复测 · 答对');
    expect(saved).toBe(2);
    expect(checked).toBe(2);
    const ko = [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find((el) => el.textContent === '韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('阅读练习');
    await see('暂无篇目');
    await click('创建本地练习');
    await see('篇目回执');
    expect(doc.body.textContent).not.toContain('새로운 글');
    await click('创建本地练习');
    await see('새로운 글');
    expect(reads).toHaveLength(2);
    expect(reads[1]).toBe(reads[0]);
    expect(doc.body.textContent).not.toContain(set.title);
    const { useNewsTopicsQuery } = await import('../../queries/reading-news-queries.js');
    const { useGenerationPresetsQuery } = await import('../../queries/generation.js');
    function Metadata() {
      const topics = useNewsTopicsQuery();
      const presets = useGenerationPresetsQuery();
      return (
        <p>
          {topics.data?.[0]?.label} {presets.data?.[0]?.name}
        </p>
      );
    }
    await render(<Metadata />);
    await see('World Example');
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
