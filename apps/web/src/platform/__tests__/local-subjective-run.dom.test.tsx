import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { PracticeItemAttempt, PracticePlanRun } from '@lexdistill/protocol';

it('主观题单题、恢复与批量离线保存，只接受匹配的完整回执，定级考试保留原入口', async () => {
  if (process.env['LEX_RULE_RUN_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_RULE_RUN_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const language = 'en';
  const runId = 'mixed';
  let run: PracticePlanRun = { id: runId, userId, language, createdAt: now, startedAt: now, status: 'IN_PROGRESS',
    blocks: [
      { id: 'single', kind: 'TRANSLATION', gradingMode: 'AI_IMMEDIATE', count: 2 },
      { id: 'batch', kind: 'TRANSLATION', gradingMode: 'AI_BATCH', count: 2 },
    ] };
  const items = ['new', 'held', 'first', 'second'].map((itemId, i) => ({
    itemId, blockId: i < 2 ? 'single' : 'batch', gradingMode: i < 2 ? 'AI_IMMEDIATE' : 'AI_BATCH',
    question: { id: itemId, type: 'TRANSLATION', prompt: '翻译', content: itemId,
      correctAnswer: 'secret', testedSkillId: 'en.grammar.test', explanation: 'why', difficultyTier: 3 },
  }));
  let attempts: PracticeItemAttempt[] = [
    { id: 'old', runId, itemId: 'held', blockId: '', status: 'SUBMITTED', userAnswer: 'kept', submittedAt: now },
    ...['first', 'second'].map(itemId => ({ id: itemId, itemId, runId, blockId: 'batch', status: 'DRAFT' as const, userAnswer: 'ok' })),
  ];
  let submissions = 0;
  const invoke = async (name: string, args: { language: string; runId?: string; request?: unknown }) => {
    expect(args.language).toBe(language);
    const result = (data: unknown) => ({ userId, language, data });
    switch (name) {
      case 'local_practice_templates': return result([]);
      case 'local_practice_runs': return result([run]);
      case 'local_practice_run': return result({ run, attempts });
      case 'local_practice_run_items': return result({ runId, items });
      case 'local_submit_practice_subjective': {
        submissions++;
        const pending = submissions <= 2 ? [{ itemId: 'new', userAnswer: 'hey' }] : submissions === 3
          ? [{ itemId: 'held', userAnswer: 'kept', previous: { id: 'old', userAnswer: 'kept' } }]
          : ['first', 'second'].map(itemId => ({ itemId, userAnswer: 'ok', previous: { id: itemId, userAnswer: 'ok' } }));
        expect(args.request).toEqual({ runId, items: pending });
        const saved = pending.map(({ itemId, userAnswer }) => {
          const score = itemId === 'held' ? 53 : 50;
          return { id: itemId === 'held' ? 'old' : itemId, itemId, runId, userAnswer,
            blockId: items.find(i => i.itemId === itemId)!.blockId, status: 'GRADED' as const,
            submittedAt: now, gradedAt: now, gradingResult: { score, isCorrect: false, mistakeDetected: true,
              source: 'rule', accuracyRate: score / 100, refinementSuggestion: 'secret',
              grammarFeedback: 'rule', nativeNuanceAdvice: 'feedback' } };
        });
        if (submissions === 1) return result([{ ...saved[0], gradingResult: { ...saved[0]!.gradingResult, score: 100 } }]);
        if (submissions === 4) return result(saved.slice(0, 1));
        if (submissions === 5) return result([saved[0], saved[0]]);
        attempts = [...attempts.filter(a => !saved.some(s => s.itemId === a.itemId)), ...saved];
        return result(saved);
      }
      case 'local_finalize_practice_run':
        expect(args.runId).toBe(runId);
        run = { ...run, status: 'COMPLETED', completedAt: now };
        return result(run);
      case 'local_practice_summary': return result({ runId, userId, language, source: 'local', summary: '四题已结算',
        totalItems: 4, submittedCount: 4, gradedCount: 4, correctCount: 0, averageScore: 50.75,
        commonIssues: [], nextPlanSuggestions: [], generatedAt: now });
      default: throw new Error(name);
    }
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const button=(label:string)=>[...doc.querySelectorAll('button')].find(b=>b.textContent?.trim().startsWith(label));
  const click=async(label:string)=>{
    await wait(()=>button(label)?.disabled===false);
    await act(async()=>button(label)!.click());
  };
  const answer=async()=>{
    await wait(()=>!!doc.querySelector('textarea'));
    const field=doc.querySelector('textarea')!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(field,'hey');
      field.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    return field;
  };
  try{
    const {default:LocalPracticePlans}=await import('../../components/review/LocalPracticePlans.js');
    const {PracticeRunWorkbench}=await import('../../components/practice/PracticeRunWorkbench.js');
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    globalThis.fetch=Object.assign(async(url:Parameters<typeof fetch>[0])=>{
      http.push(new URL(String(url),'http://localhost').pathname);
      throw new Error('Gateway');
    },{preconnect:original.preconnect});
    const render=(ui: React.ReactNode)=>act(async()=>dom.root.render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    const offline=()=>render(<LocalPracticePlans userId={userId} language="en"/>);
    const restart=async()=>{await render(null);client.clear();};
    await offline();
    await click('进行中');
    await see('规则估分');
    const field = await answer();
    expect(doc.body.textContent).not.toContain('secret');
    await click('提交并批改');
    await see('批改回执');
    expect(field.value).toBe('hey');
    await click('提交并批改');
    await see('规则估分 50');
    await click('恢复规则批改');
    await see('规则估分 53');
    for (const count of [4, 5]) {
      await click('批量提交主观题');
      await wait(() => submissions === count && !button('批量提交主观题')?.disabled);
      await see('批改回执');
      expect(button('完成练习')?.disabled).toBe(true);
    }
    await click('批量提交主观题');
    await see('4/4 已完成');
    await restart();
    await render(<PracticeRunWorkbench userId={userId} runId={runId} language="en"/>);
    await see('规则估分 53');
    await click('完成练习');
    await see('四题已结算');
    expect(http).toEqual([]);
    expect(submissions).toBe(6);
    await restart();
    onlineManager.setOnline(true);
    run = { ...run, status: 'IN_PROGRESS' };
    attempts = [{ id: 'first', itemId: 'first', runId, blockId: 'batch', status: 'DRAFT', userAnswer: 'ok' }];
    await render(<PracticeRunWorkbench placement userId={userId} runId={runId} language="en"/>);
    await answer();
    await click('提交并批改');
    await wait(() => http.length === 1);
    await click('批量提交主观题');
    await wait(() => http.length === 2);
    expect(http).toEqual(Array(2).fill('/api/learning/assess/' + userId));
    await restart();
    // Other desktop profiles keep both HTTP calls scoped to the chosen profile.
    const { PracticeRunner } = await import('../../components/practice/PracticeRunner.js');
    const remote = 'another-profile';
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const grade = { source: 'rule', isCorrect: false, score: 50 };
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      posts.push({ url: new URL(String(url), 'http://localhost').pathname, body });
      if (body.action === 'grade') return Response.json(grade);
      if (body.action === 'grade_batch') return Response.json({ results: [{ itemId: 'first', grading: grade }] });
      return Response.json({ ...body, id: 'attempt', status: 'GRADED' });
    }, { preconnect: original.preconnect });
    const remoteItem = (itemId: string, gradingMode: 'AI_IMMEDIATE' | 'AI_BATCH') => ({
      itemId, gradingMode, blockId: gradingMode === 'AI_BATCH' ? 'batch' : 'single',
      question: { ...items[0]!.question, type: 'TRANSLATION' as const },
    });
    await render(<PracticeRunner userId={remote} language="en" runId={runId}
      items={[remoteItem('new', 'AI_IMMEDIATE'), remoteItem('first', 'AI_BATCH')]}
      attempts={[{ id: 'first', runId, itemId: 'first', blockId: 'batch', status: 'DRAFT', userAnswer: 'ok' }]} />);
    await answer();
    await click('提交并批改');
    await wait(() => posts.length === 2);
    await click('批量提交主观题');
    await wait(() => posts.length === 4);
    for (const [n, itemId] of ['new', 'first'].entries()) {
      expect(posts[2 * n]).toMatchObject({ url: '/api/learning/assess/' + remote,
        body: { action: n === 0 ? 'grade' : 'grade_batch' } });
      expect(posts[2 * n + 1]).toMatchObject({ url: '/api/practice/runs/submit-subjective',
        body: { userId: remote, runId, itemId, gradingResult: grade } });
    }
    expect(submissions).toBe(6);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
