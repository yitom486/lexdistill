import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线查看冻结计划和最新作答，拒收错档案、错运行和跨语种回执', async () => {
  if (process.env['LEX_PLAN_READ_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PLAN_READ_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const http: string[] = [];
  const now = '2026-12-12T12:00:00.000Z';
  const blocks = [{ id: 'b', kind: 'QUIZ', count: 2, gradingMode: 'AUTO_IMMEDIATE' }];
  const run = { id: 'done', userId, language: 'ja', status: 'COMPLETED', blocks, startedAt: now, createdAt: now, templateId: 't', templateRevision: 1 };
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const language = args['language'] === 'ko' ? 'ko' : 'ja';
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'platform_window_is_maximized') return false;
    calls.push(name);
    const result = (data: unknown) => ({ userId, language, data });
    if (name === 'local_practice_templates') return result(language === 'ko' ? [] : [
      { id: 't', userId: ++templates === 1 ? 'other' : userId, language, name: '复习模板', enabled: false,
        revision: 2, blocks, createdAt: now, updatedAt: now },
    ]);
    if (name === 'local_practice_runs') return result(language === 'ko' ? [] : [run]);
    expect(args).toEqual({language: 'ja', runId: 'done'});
    if (name === 'local_practice_run') return result({run, attempts: [
      { id: 'a', runId: 'done', blockId: '', itemId: 'i', status: 'DRAFT', userAnswer: '草稿内容' },
    ]});
    if (name === 'local_practice_run_items') return result({runId: ++items === 1 ? 'wrong' : 'done', items: [
      { itemId: 'i', blockId: 'b', gradingMode: 'AUTO_IMMEDIATE', question: { id: 'q', type: 'FILL_IN_BLANK',
        prompt: '日语填空', content: '内容', correctAnswer: 'secret', explanation: '解析', testedSkillId: 'ja.test' } },
    ]});
    if (name === 'local_practice_summary') return result({
      userId, language: ++summaries === 1 ? 'ko' : 'ja', runId: 'done', source: 'local', summary: '本轮结果',
      totalItems: 2, submittedCount: 0, gradedCount: 0, correctCount: 0, averageScore: 0, commonIssues: [],
      nextPlanSuggestions: ['继续练习'], generatedAt: now,
    });
    throw new Error(name);
  };
  const calls: string[] = [];
  let templates = 0, items = 0, summaries = 0;
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text));
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      http.push(String(url));
      throw new Error('本地作答历史不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('练习计划');
    await see('模板回执');
    expect(doc.body.textContent).not.toContain('复习模板');
    await click('重试');
    await see('复习模板');
    await see('已停用');
    await click('已完成');
    await see('题目回执');
    await see('汇总回执');
    expect(doc.body.textContent).not.toContain('日语填空');
    expect(doc.body.textContent).not.toContain('本轮结果');
    await click('重试题目');
    await see('日语填空');
    await see('草稿内容');
    expect(doc.body.textContent).not.toContain('secret');
    await click('重试汇总');
    await see('本轮结果');
    expect(calls.filter(name => !['local_practice_templates','local_practice_runs','local_practice_run',
      'local_practice_run_items','local_practice_summary'].includes(name))).toEqual([]);
    const ko = [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(el=>el.textContent==='韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('练习计划');
    await see('当前语种暂无练习记录');
    expect(doc.body.textContent).not.toContain('日语填空');
    expect(http).toEqual([]);
    // The same reads drive the full workbench. Empty items alone never authorize assembly.
    await render(null);
    onlineManager.setOnline(true);
    const { PracticeRunWorkbench } = await import('../../components/practice/PracticeRunWorkbench.js');
    const assembled: string[] = [];
    const fullInvoke = async (name: string, { runId, language }: { runId: string; language: string }) => {
      const result = (data: unknown) => ({ userId, language, data });
      if (name === 'local_assemble_practice_run') {
        assembled.push(runId);
        return result({run:{...run,id:runId,language,status:'IN_PROGRESS'},blocks:[],totalItems:0,
          skippedBlocks:[{blockId:'b',kind:'QUIZ',reason:'LEVEL_GATE'}]});
      }
      if (name === 'local_practice_run_items') return result({ runId, items: [] });
      if (name === 'local_practice_run') {
        if (runId === 'broken') throw new Error('进度读取失败');
        return result({ run: { ...run, language, id: runId, status: runId === 'finished' ? 'COMPLETED' : 'IN_PROGRESS' }, attempts: [] });
      }
      if (name === 'local_practice_summary') return result({
        userId, language, runId, source: 'local', summary: '完整模式复盘', totalItems: 2,
        submittedCount: 2, gradedCount: 2, correctCount: 2, averageScore: 100, commonIssues: [],
        nextPlanSuggestions: [], generatedAt: now,
      });
      throw new Error(name);
    };
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke: fullInvoke } }, configurable: true });
    const workbench = (id: string) => render(<PracticeRunWorkbench key={id} runId={id} placement={id === 'exam'} language="en" userId={userId} />);
    await workbench('broken');
    await see('进度读取失败');
    await workbench('finished');
    await see('完整模式复盘');
    expect(http).toEqual([]);
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      http.push(String(init?.method) + ' ' + new URL(String(url), 'http://localhost').pathname);
      return Response.json({ run, blocks: [], totalItems: 0 });
    }, { preconnect: original.preconnect });
    await workbench('active');
    await see('当前等级');
    expect(assembled).toEqual(['active']);
    expect(http).toEqual([]);
    await workbench('exam');
    await see('定级考试卷不完整');
    expect(assembled).toEqual(['active']);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
