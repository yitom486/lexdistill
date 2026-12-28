import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, notifyManager, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';

it('离线单题与听写共用本地判分，错配回执和丢失响应不能算完成', async () => {
  if (process.env['LEX_LOCAL_ANSWER'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_LOCAL_ANSWER: '1' }, stdout:'pipe', stderr:'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({exit, output:exit ? stdout + stderr : ''}).toEqual({exit:0,output:''});
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({defaultOptions:{queries:{retry:false,gcTime:Infinity}}});
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const question = { id:'q', type:'CHOICE', category:'课内', prompt:'选词', content:'She ___ home.', options:['go','went'],
    correctAnswer:'went', testedSkill:'en.grammar.past', explanation:'使用过去式' };
  const requests: Array<{questionId:string; submissionId:string; userAnswer:string}> = [];
  let mode = 'lost';
  const http: string[] = [];
  const durations: Array<{ durationMs: number }> = [];
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const language = args['language'];
    if (name === 'local_learning_progress') {
      const snapshot = progressFixture(language === 'ko' ? 'ko' : 'en');
      snapshot.dailyTask.listeningMinutes = snapshot.profile.totalStudyMinutes = 0.25;
      return snapshot;
    }
    if (name === 'local_record_activity') {
      const entry = args['entry'] as typeof durations[number];
      durations.push(entry);
      return { ...progressFixture('ko').dailyTask, listeningMinutes:0.25 + entry.durationMs / 60000 };
    }
    if (name === 'local_questions') return {userId,language,data:[question]};
    if (name !== 'local_submit_quiz_answer') throw new Error(name);
    const request = args['request'] as typeof requests[number];
    requests.push(request);
    expect(Object.keys(request).sort()).toEqual(['questionId','submissionId','timeSpentMs','userAnswer']);
    if (mode === 'lost') throw new Error('未收到保存结果');
    const correct = request.userAnswer === 'B' || request.userAnswer === '아침';
    return {
      userId:mode === 'owner' ? 'other' : userId, language:mode === 'language' ? 'ja' : language,
      data:{ questionId:mode === 'question' ? 'other' : request.questionId, submissionId:mode === 'id' ? 'other' : request.submissionId,
        correctAnswer:mode === 'blank' ? ' ' : language === 'ko' ? '아침' : 'went', explanation:'解析已确认',
        isCorrect:correct, score:mode === 'score' ? 0.5 : Number(correct), persistedToDb:mode !== 'unsaved' },
    };
  };
  const wait = async (test: () => boolean) => {
    for (let i=0; i<100 && !test(); i++) await act(async () => { await Bun.sleep(10); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const has = (text:string) => !!doc.body.textContent?.includes(text);
  const button = (text:string) => [...doc.querySelectorAll('button')].find(b=>b.textContent?.trim().startsWith(text));
  const click = async (text:string) => {
    await wait(() => button(text)?.disabled === false);
    await act(async () => button(text)!.click());
  };
  const render = (ui:React.ReactNode) => act(async () => dom.root.render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>));
  try {
    globalThis.fetch = Object.assign(async (url:Parameters<typeof fetch>[0]) => {
      http.push(String(url)); throw new Error('unexpected HTTP');
    }, { preconnect:original.preconnect });
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const { LocalQuestions } = await import('../../components/review/LocalQuestions.js');
    const { DictationQuestion } = await import('../../components/listening/DictationQuestion.js');
    const { practiceHistoryKey } = await import('../../queries/assessment.js');
    const history = practiceHistoryKey({ userId, language:'en' });
    const keys = [QUERY_KEYS.MISTAKES,QUERY_KEYS.PROFILE,QUERY_KEYS.ACTIVITY_HISTORY,QUERY_KEYS.DAILY_TASK,history];
    for (const key of keys) client.setQueryData(key, {});
    await render(<LocalQuestions language="en" />);
    expect(has('使用过去式')).toBe(false);
    await click('查看参考答案');
    expect(has('使用过去式')).toBe(true);
    await click('开始练习');
    expect(has('使用过去式')).toBe(false);
    expect(has('朗读题干')).toBe(false);
    await click('B.');
    await act(async () => { const submit = button('提交答案')!; submit.click(); submit.click(); });
    await wait(() => has('未收到保存结果'));
    expect(requests).toHaveLength(1);
    for (mode of ['owner','language','question','id','blank','unsaved','score']) {
      const before = requests.length;
      await click('提交答案');
      await wait(() => requests.length > before && !!doc.querySelector('[role=alert]') && !button('提交答案')?.disabled);
      expect(has('解析已确认')).toBe(false);
    }
    expect(client.getQueryState(history)?.isInvalidated).toBe(false);
    mode = 'ok';
    await click('提交答案');
    await wait(() => has('解析已确认'));
    expect(new Set(requests.map(r=>r.submissionId)).size).toBe(1);
    expect(requests[0]).toMatchObject({questionId:'q',userAnswer:'B'});
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(has('询问导师')).toBe(false);
    await click('完成本轮');
    await wait(() => has('答对 1 / 1'));
    await click('再练一轮');
    await click('A.');
    await click('提交答案');
    await wait(() => has('标准答案：went'));
    expect(requests.at(-1)?.submissionId).not.toBe(requests[0]?.submissionId);
    await click('返回题库');
    await wait(() => !!button('开始练习'));
    expect(has('使用过去式')).toBe(false);

    const item = { id:'listening',sourceLesson:'lesson', speaker:'', fullJapanese:'좋은 아침', chinese:'早安',
      blankPrompt:'听写', clozeDisplay:'좋은 ___', targetWord:'아침', furiganaHint:'', categoryTag:'听写',
      testedSkillId:'ko.listening.sample',grammarExplanation:'说明' };
    await render(<DictationQuestion item={item} language="ko" last onNext={() => {}} />);
    const { useTtsStore } = await import('../../stores/useTtsStore.js');
    const { activityCalendar } = await import('../../components/learner-dashboard/activity-calendar.js');
    const ko = progressFixture('ko').dailyTask;
    expect(activityCalendar([{ ...ko,listeningMinutes:0.25 }]).days.at(-1)?.activities).toContain('听力 15 秒');
    expect(activityCalendar([{ ...ko,listeningMinutes:1.25 }]).days.at(-1)?.activities).toContain('听力 1 分钟 15 秒');
    const callbacks: import('../../stores/useTtsStore.js').SpeakOptions[] = [];
    await act(async () => useTtsStore.setState({speak:async (_text, options) => { callbacks.push(options!); }}));
    await click('播放音频');
    callbacks[0]?.onStart?.();
    await act(async () => { callbacks[0]?.onError?.(new Error('audio')); callbacks[0]?.onEnd?.(); });
    await act(async () => { await Bun.sleep(12); });
    expect(durations).toHaveLength(0);
    await click('播放音频');
    callbacks[1]?.onStart?.();
    await Bun.sleep(15);
    await act(async () => { callbacks[1]?.onEnd?.(); callbacks[1]?.onEnd?.(); });
    await wait(() => durations.length > 0);
    expect(durations).toHaveLength(1);
    expect(durations[0]).toMatchObject({kind:'listening',language:'ko',expectedMinutes:0.25,date:ko.activityDate});
    expect(durations[0]!.durationMs).toBeGreaterThan(0);
    const input = doc.querySelector('input')!;
    const typeAnswer = async (value:string) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype,'value')!.set!.call(input,value);
      input.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    mode='lost';
    await typeAnswer('밤');
    await click('提交答案');
    await wait(() => has('未收到保存结果'));
    const previous = requests.at(-1)!.submissionId;
    mode='ok';
    await typeAnswer(' 아침 ');
    await click('提交答案');
    await wait(() => has('回答正确'));
    expect(requests.at(-1)).toMatchObject({questionId:'listening',userAnswer:'아침'});
    expect(requests.at(-1)?.submissionId).not.toBe(previous);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    // React Query batches notifications on the next task, even after the last await.
    await act(async () => { await new Promise<void>(resolve => notifyManager.schedule(resolve)); });
    dom.teardown();
    client.clear();
    onlineManager.setOnline(online);
    globalThis.fetch = original;
  }
}, 30000);
