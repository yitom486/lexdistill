import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线计划校验归属、日期和进度，课程与等级按语种读取', async () => {
  if (process.env['LEX_PLANNING_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PLANNING_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const { unitsForTrack } = await import('@lexdistill/learner-core');
  let reads = 0;
  let writes = 0;
  let marks = 0;
  let done = false;
  const today = new Date().toISOString().slice(0,10);
  const question: NonNullable<import('@lexdistill/protocol').DailyWarmup['current']> = {id:'a',prompt:'请选择',kind:'conversation',choices:['回答甲','回答乙']};
  const warmup: import('@lexdistill/protocol').DailyWarmup = {goal:'DAILY_CONVERSATION',conversation:true,minutes:2,revision:0,paused:false,
    history:[], current:question};
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'local_update_warmup') {
      writes++;
      const scope = { planId: 'plan', language:'ja', date:today };
      const action = writes < 3 ? { type:'pause' } : writes === 3 ? { type:'resume' }
        : {type:'answer',itemId:'a',choice:1};
      expect(args['command']).toEqual({ ...scope, revision:warmup.revision, action });
      if (writes===1) return { ...scope, userId: 'another', data:{...warmup,revision:1,paused:true} };
      warmup.revision++;
      warmup.paused = action.type === 'pause';
      if (action.type === 'answer') {
        warmup.current=null;
        warmup.history.push({...question,choice:1,correct:true,feedback:'本机反馈',answeredAt:new Date().toISOString()});
      }
      return { ...scope,userId,data:structuredClone(warmup) };
    }
    const language = args['language'] === 'ko' ? 'ko' : 'ja';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    const units = unitsForTrack(language);
    if (name === 'local_level_info') return { userId, language, data: { level:'NOVICE', hint: language + ' 阶段提示' } };
    if (name === 'local_course_route') return { userId, language, data: {
      units: units.map((unit, i) => ({unit,status:i ? 'locked':'available',progress:'0/5',needsReview:false})),
      nextUpId:units[0]?.id,
    } };
    if (name === 'local_complete_plan_step') {
      expect(args['command']).toEqual({planId:'plan',language:'ja',date:today,stepId:'step_cards'});
      marks++;
      done=marks>1;
    }
    if (name === 'local_daily_plan' || name === 'local_complete_plan_step') {
      ++reads;
      const createdAt = new Date().toISOString();
      const badMark=name==='local_complete_plan_step' && marks===1;
      return { id:badMark?'stale':'plan', createdAt, userId: reads===1 ? 'another' : userId, language,
        planDate:reads===2 ? '2001-04-01' : createdAt.slice(0,10),
        steps:[{id:'step_cards',kind:'CARDS',navigateTo:'CARDS',title:language+' 到期复习',
          summary:'复习',targetCount:3,currentCount:1,done:badMark||done}],
        completedCount:reads===3 || badMark || done ? 1 : 0, totalCount:1,
        warmup:structuredClone(warmup),
      };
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
      throw new Error('离线计划不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('今日计划');
    for (let i=1;i<=3;i++) {
      await wait(() => reads===i && !!doc.querySelector('[role=alert]'));
      expect(doc.body.textContent).not.toContain('ja 到期复习');
      await click('重新读取');
    }
    await see('ja 到期复习');
    await see('ja 阶段提示');
    await see('元音入门');
    await click('暂停练习');
    await see('热身回执');
    expect(doc.body.textContent).not.toContain('继续练习');
    await click('暂停练习');
    await see('继续练习');
    await see('保留原目标和进度');
    await click('继续练习');
    await see('回答乙');
    await click('回答乙');
    await see('本机反馈');
    await see('短练习已完成');
    await click('记录已完成活动');
    await see('步骤回执');
    expect(doc.body.textContent).not.toContain('1 / 1 项完成');
    await click('记录已完成活动');
    await see('1 / 1 项完成');
    expect(writes).toBe(4);
    expect(marks).toBe(2);
    const ko = [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(el=>el.textContent==='韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('今日计划');
    await see('ko 到期复习');
    await see('ko 阶段提示');
    await see('韩语入门 24 词');
    expect(doc.body.textContent).not.toContain('ja 到期复习');
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
