import React from 'react';
import type { TextbookWrite } from '../textbook-request.js';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('错题和题库离线分语种读取，拒收错配回执，重试保存不访问 Gateway', async () => {
  if (process.env['LEX_NOTEBOOK_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_NOTEBOOK_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  let attempts = 0;
  let reads = 0;
  const recordedAt = '2026-12-18T00:00:00Z';
  const question = { id: 'q1', type:'CHOICE' as const, category:'课内', prompt:'选词', content:'空格题',
    correctAnswer:'A', testedSkill:'jp.reading.test', explanation:'解释', options:[{key:'A',text:'甲'},{key:'B',text:'乙'}] };
  let saves = 0;
  let batch: unknown[] = [];
  let finishBatch = () => {};
  const pendingBatch = new Promise<void>(resolve => { finishBatch = resolve; });
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const language = args['language'] === 'ko' ? 'ko' : 'ja';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_mistakes') return {userId: ++reads === 1 ? 'other' : userId, language, data:[{
      id:'m', categoryTag:'助词', prompt:'填空', sentence:language+' 订正', userWrongAnswer:'no', correctAnswer:'yes',
      testedSkillId:'jp.reading.test',reviewNote:'提示',recordedAt,consecutiveCorrect:attempts,retryCount:attempts,isResolved:false,
    }]};
    if (name === 'local_retry_mistake') {
      expect(args).toEqual({language:'ja',retry:{mistakeId:'m',recordedAt,retryCount:0,answer:'YES'}});
      attempts++;
      return {userId,language,data:{mistakeId:'m',recordedAt,isCorrect:true,retryCount:1,consecutiveCorrect:1,isResolved:false}};
    }
    if (name === 'local_questions') return {userId,language,data:[{...question,content:language+' 空格题',options:['甲','乙'],
      reading:{setId:'s',title:'文章',body:language+' 原文'}}]};
    if (name === 'local_save_questions') {
      expect(args).toEqual({language:'ja',questions:[question]});
      return {userId,language,data: [++saves===1?'other':question.id]};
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
      throw new Error('错题本不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('错题本');
    await see('错题本读取失败');
    expect(doc.body.textContent).not.toContain('ja 订正');
    await click('重新读取');
    await see('ja 订正');
    await click('发起错题定向冲刺');
    await wait(() => !!doc.querySelector('#sprint-answer'));
    const input = doc.querySelector<HTMLInputElement>('#sprint-answer')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input,' YES ');
      input.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await click('验证答案');
    await see('订正正确，结果已保存');
    expect(attempts).toBe(1);
    await click('本地题库');
    await see('ja 空格题');
    await see('ja 原文');
    await see('甲');
    const ko = [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(el=>el.textContent==='韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('本地题库');
    await see('ko 空格题');
    expect(doc.body.textContent).not.toContain('ja 原文');
    const { usePrependQuestionMutation } = await import('../../queries/cards-mistakes-questions.js');
    function Save() {
      const mutation = usePrependQuestionMutation(userId,'ja');
      return <button onClick={() => mutation.mutate(question)}>{mutation.isError?'重试保存':mutation.isSuccess?'已保存':'保存题目'}</button>;
    }
    await render(<Save />);
    await click('保存题目');
    await see('重试保存');
    await click('重试保存');
    await see('已保存');
    expect(http).toEqual([]);

    // A stored textbook can contain both objective and translation exercises.
    // The browser still collects and then saves the objective pool before presenting.
    const { useStoredLessonActions } = await import('../../components/textbook/useStoredLessonActions.js');
    const { useStudySessionStore } = await import('../../stores/useStudySessionStore.js');
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const profile = useUserProfileStore.getState().profile;
    useUserProfileStore.setState({ profile: { ...profile, userId, targetLanguage: 'ja' } });
    const generated = { id:'first', type:'FILL_IN_BLANK',prompt:'Answer', content:'text',correctAnswer:'YES',
      explanation:'why',testedSkillId:'jp.reading.lesson',difficultyTier:2,acceptableVariants:['yes'] };
    let collections = 0;
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?:RequestInit) => {
      if (String(url).includes('/api/questions/' + userId)) {
        batch = JSON.parse(String(init?.body)) as unknown[];
        await pendingBatch;
        return Response.json({});
      }
      expect(String(url)).toContain('/api/textbook-quiz/' + userId);
      collections++;
      return Response.json({ bookTitle:'Book',lessonTitle:'Unit',collectionId:'collection',questions:[
        generated, {...generated,id:'translation',type:'TRANSLATION'}, {...generated,id:'last'},
      ] });
    }, { preconnect: original.preconnect });
    function Textbook() {
      const actions = useStoredLessonActions({
        currentBook: { id:'book',documentId:'doc',title:'Book',language:'JA',shortTitle:'B',publisher:'',totalLessons:1,level:'',lessons:[] },
        currentLesson:undefined,vocabularyEntries:[],onStartLessonQuiz:()=>{},
      });
      return <button disabled={actions.quizzing} onClick={() => void actions.startRealLessonQuiz('doc','lesson','Unit')}>课内组题</button>;
    }
    onlineManager.setOnline(true);
    await render(<Textbook />);
    await click('课内组题');
    await wait(() => batch.length === 2);
    expect(useStudySessionStore.getState().presentedQuiz).toBeNull();
    finishBatch();
    await wait(() => !!useStudySessionStore.getState().presentedQuiz);
    expect(useStudySessionStore.getState().presentedQuiz?.questions.map(q => q.id)).toEqual(['first','last']);
    expect(useStudySessionStore.getState().presentedQuiz?.collectionId).toBe('collection');
    expect(batch).toMatchObject([{id:'first',difficultyTier:2,acceptableVariants:['yes']},{id:'last'}]);
    expect(collections).toBe(1);
    // The desktop receives one committed receipt even when the active connection is offline.
    onlineManager.setOnline(false);
    useStudySessionStore.setState({presentedQuiz:null});
    let translationOnly = false;
    const calls: string[] = [];
    const desktop = async (name:string, args: { request: Extract<TextbookWrite, {kind:'lessonQuiz'}> }) => {
      if (name !== 'local_textbook_write') throw new Error(name);
      const {requestId} = args.request;
      calls.push(requestId);
      expect(args.request).toEqual({kind:'lessonQuiz',documentId:'doc',lessonId:'lesson',count:5,language:'ja',requestId});
      return {userId,data:{requestId,documentId:'doc',lessonId:'lesson',language:'ja',bookTitle:'Book',lessonTitle:'Unit',
        collectionId:'pcol_lesson_'+requestId,objectiveIds:translationOnly ? [] : ['first','last'],
        questions:translationOnly ? [{...generated,type:'TRANSLATION'}] : [generated,{...generated,id:'translation',type:'TRANSLATION'},{...generated,id:'last'}]}};
    };
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke:desktop}},configurable:true});
    await render(<Textbook key="desktop" />);
    await click('课内组题');
    await wait(() => !!useStudySessionStore.getState().presentedQuiz);
    expect(calls).toHaveLength(1);
    expect(collections).toBe(1);
    expect(useStudySessionStore.getState().presentedQuiz?.collectionId).toBe('pcol_lesson_'+calls[0]);
    expect(useStudySessionStore.getState().presentedQuiz?.questions.map(q=>q.id)).toEqual(['first','last']);
    translationOnly = true;
    useStudySessionStore.setState({presentedQuiz:null});
    await click('课内组题');
    await wait(() => calls.length === 2 && !doc.querySelector('button:disabled'));
    expect(calls[0]).not.toBe(calls[1]);
    expect(useStudySessionStore.getState().presentedQuiz).toBeNull();
    expect(collections).toBe(1);
    useUserProfileStore.setState({profile});
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
