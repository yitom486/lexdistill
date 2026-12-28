import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线分页核对练习历史和考试轮次，拒收错误账号、页码和题目', async () => {
  if (process.env['LEX_EVIDENCE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_EVIDENCE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const { DrizzleLearnerRepository } = await import('../../../../gateway/src/infrastructure/drizzle-learner-repository.js');
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  await repo.updateLearnerProfile(userId,{ targetLanguage:'ja', studyGoal:'JLPT_N2' });
  const goal = 'JLPT_N2';
  const item = repo.examBoard(userId,goal).items[0]!;
  for (const round of [1,2]) repo.submitExam(userId,goal,{itemId:item.id,round,response:{type:'choice',index:round}});
  for (let i=0;i<9;i++) db.run(
    "INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,time_spent_ms,tested_skill_id,created_at) VALUES(?,?,'ja','question','yes',1,1,0,'jp.test','2026-11-02T00:00:00Z')",
    [String(i),userId]);
  let boardReads = 0;
  let historyReads = 0;
  let reviews = 0;
  let submissions = 0;
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const language = args['language'] === 'ko' ? 'ko' : 'ja';
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_progress') {
      const data = progressFixture(language);
      if (language === 'ja') data.profile.studyGoal = goal;
      return data;
    }
    if (name === 'local_practice_history') {
      const offset = Number(args['offset']);
      return {offset: ++historyReads === 1 ? 10 : offset, data: repo.practiceHistory(userId,language,10,offset)};
    }
    if (name === 'local_exam_board') {
      expect(args).toEqual({goal});
      return {userId: ++boardReads===1 ? 'other' : userId, language, data:repo.examBoard(userId,goal)};
    }
    if (name === 'local_submit_exam') {
      const request = { itemId:item.id, round:3, response:{type:'choice' as const,index:3} };
      expect(args).toEqual({goal,request});
      const data = repo.submitExam(userId,goal,request);
      if (++submissions === 1) data.round = 4;
      return { userId, language, data };
    }
    if (name === 'local_exam_review') {
      const round = Number(args['round']);
      expect(args).toEqual({goal,itemId:item.id,round});
      const data = repo.examReview(userId,goal,item.id,round);
      if (++reviews===1) data.item.id='other';
      return {userId,language,data};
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
      throw new Error('本地作答历史不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('练习记录');
    await see('无法核对本机作答记录');
    await click('重试');
    await see('共 11 条作答记录');
    await click('下一页');
    await see('11–11 / 11');
    await click('按来源与考点汇总');
    await see('条件或判分不明 9/9');
    await click('打开专项');
    await see('专项回执与当前档案不符');
    expect(doc.body.textContent).not.toContain(item.title);
    await click('重新读取');
    await see(item.title);
    await click(item.title);
    await see('第 2 轮');
    expect(doc.body.textContent).toContain('再练一次');
    await click('上一轮');
    await see('专项回执与题目不符');
    await click('重新读取');
    await see('第 1 轮');
    await click('下一轮');
    await see('第 2 轮');
    await click('再练一次');
    if (item.kind !== 'objective') throw new Error('expected choice');
    await click(item.options[3]!);
    await click('提交答案');
    await see('专项回执与题目不符');
    await click('提交答案');
    await see('第 3 轮');
    await see('共 12 条作答记录');
    expect(submissions).toBe(2);
    await click('上一轮');
    await see('第 2 轮');
    await click('听力');
    expect(doc.body.textContent).not.toContain('播放听力');
    await see('完整模式');
    const ko = [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(el=>el.textContent==='韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('练习记录');
    await see('当前语种尚无作答记录');
    expect(doc.body.textContent).not.toContain('打开专项');
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
    db.close();
  }
}, 20000);
