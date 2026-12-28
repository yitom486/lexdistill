import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { PracticeItemAttempt, PracticePlanRun, PracticePlanTemplate } from '@lexdistill/protocol';

it('断网开练重试、保存草稿、重启恢复以及完整模式继续作答', async () => {
  if (process.env['LEX_PRACTICE_RUN_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PRACTICE_RUN_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const template: PracticePlanTemplate = { id:'t', name:'写作练习', enabled:true, revision:3, language, userId,
    blocks:[{ id:'b', kind:'TRANSLATION', gradingMode:'AI_BATCH', count:2 }], createdAt:now, updatedAt:now };
  const runs: PracticePlanRun[] = [];
  const attempts: PracticeItemAttempt[] = [];
  const starts: string[] = [];
  let assembled = false;
  let requests = 0;
  let saves = 0;
  const invoke = async (name: string, args: { language: string; runId?: string; request?: {
    id: string; runId: string; itemId: string; template?: PracticePlanTemplate;
    userAnswer: string; previous: PracticeItemAttempt | null;
  } }) => {
    expect(args.language).toBe(language);
    const result = (data: unknown) => ({ userId, language, data });
    if (name === 'local_practice_templates') return result([template]);
    if (name === 'local_practice_runs') return result(runs);
    if (name === 'local_start_practice_run') {
      const request = args.request!;
      expect(request.template).toEqual(template);
      starts.push(request.id);
      if (!runs.length) runs.push({id:request.id,userId,language,templateId:'t',templateRevision:3,
        blocks:template.blocks,createdAt:now,startedAt:now,status:'IN_PROGRESS'});
      if (starts.length === 1) return result({ ...runs[0], templateRevision:4 });
      return result(runs[0]);
    }
    const runId = runs[0]!.id;
    if (name === 'local_assemble_practice_run') {
      expect(args.runId).toBe(runId);
      if (++requests === 1) return result({run:runs[0],blocks:[],totalItems:3,skippedBlocks:[]});
      if (requests === 2) return result({run:runs[0],blocks:[],totalItems:0,skippedBlocks:[{blockId:'b',kind:'TRANSLATION',reason:'NEED_LESSON'}]});
      assembled = true;
      return result({run:runs[0],blocks:[{blockId:'b',collectionId:'c',itemCount:1}],totalItems:1,skippedBlocks:[]});
    }
    if (name === 'local_practice_run') {
      if (saves === 1) throw new Error('读取进度失败');
      return result({run:runs[0],attempts:[...attempts]});
    }
    if (name === 'local_practice_run_items') return result({ runId, items: assembled ? [
      {itemId:'i', blockId:'b', gradingMode:'AI_BATCH', question:{id:'q',type:'TRANSLATION',prompt:'翻译练习',
        content:'早上好',correctAnswer:'secret',explanation:'hint',testedSkillId:'en.test',difficultyTier:3}},
    ] : [] });
    if (name === 'local_save_practice_draft') {
      const req = args.request!;
      expect([req.runId,req.itemId]).toEqual([runId,'i']);
      expect(req.previous).toEqual(attempts[0] ?? null);
      const draft: PracticeItemAttempt = {id:'draft',runId,itemId:'i',blockId:'b',status:'DRAFT',userAnswer:req.userAnswer};
      if (++saves === 1) return result({...draft,itemId:'wrong'});
      attempts[0]=draft;
      return result(draft);
    }
    throw new Error(name);
  };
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
      throw new Error('开练和存草稿不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const {default: LocalPracticePlans} = await import('../../components/review/LocalPracticePlans.js');
    const {PracticePlanPanel} = await import('../../components/practice/PracticePlanPanel.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    const offline = () => render(<LocalPracticePlans userId={userId} language={language} />);
    const restart = async () => { await render(null); client.clear(); };
    const field = () => doc.querySelector('textarea')!;
    const type = async (text:string) => act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype,'value')!.set!;
      setter.call(field(),text);
      field().dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await offline();
    await wait(() => [...doc.querySelectorAll('button')].some(b => b.textContent?.trim() === '创建练习'));
    await click('创建练习');
    await see('开练回执');
    await click('创建练习');
    await wait(() => [...doc.querySelectorAll('button')].some(b => b.textContent === '本地组题' && !b.disabled));
    await click('本地组题');
    await see('组题回执');
    await click('重试组题');
    await see('先完成相关讲义');
    await click('重试组题');
    await wait(() => !!field());
    expect(requests).toBe(3);
    await see('已组 1/2 题');
    expect(starts).toHaveLength(2);
    expect(starts[0]).toBe(starts[1]!);
    await restart();
    await offline();
    await see('进行中');
    await click('进行中');
    await wait(() => !!field());
    await see('已组 1/2 题');
    expect(doc.body.textContent).not.toContain('secret');
    await type('draft 1');
    await click('保存草稿');
    await see('草稿回执');
    expect(field().value).toBe('draft 1');
    await click('重试保存');
    await see('草稿已保存');
    await restart();
    await render(<PracticePlanPanel userId={userId} language={language} />);
    await see('继续练习');
    await click('继续练习');
    await wait(() => field()?.value === 'draft 1');
    await type('draft 2');
    await click('保存草稿');
    await wait(() => attempts[0]?.userAnswer === 'draft 2');
    await see('草稿已保存');
    await restart();
    await offline();
    await see('进行中');
    await click('进行中');
    await wait(() => field()?.value === 'draft 2');
    await type('in another window');
    attempts[0] = {...attempts[0]!,userAnswer:'newer answer'};
    await act(async () => { await client.invalidateQueries(); });
    await see('草稿已在别处更新');
    expect(field().value).toBe('in another window');
    await click('放弃本次修改');
    expect(field().value).toBe('newer answer');
    attempts[0] = {...attempts[0]!,status:'SUBMITTED'};
    await act(async () => { await client.invalidateQueries(); });
    await see('已提交');
    expect(field()).toBeNull();
    expect(saves).toBe(3);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
