import React from 'react';
import { BankAnswerSubmitSchema, type BankAnswerSubmit, type BankSubmissionRecord } from '@lexdistill/protocol';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('出题历史断网可看，任务归属、视图和作答在缓存前校验', async () => {
  if (process.env['LEX_GENERATION_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_GENERATION_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const taskId = 'saved';
  const paperId = 'p1';
  const status = {status:'COMPLETED',expiresAt:'2026-12-31T00:00:00.000Z',isExpired:false};
  const summary = {...status,taskId,language:'en',targetLevel:'B1',usedQuestions:2,usedPapers:1,paperCount:1};
  const task = {...status,binding:{userId,taskId,sessionId:'s',turnId:'t'},config:{
    language:'en',targetLevel:'B1',modelId:'test',promptVersion:'v1',categoryLimits:{GRAMMAR:2},maxQuestions:2,
    allowedAnswerTypes:['FILL_BLANK','SHORT_ANSWER'],maxDifficultyTier:3,maxAudio:0,maxAudioAttempts:0,maxPapers:1,maxPaperItems:2,textbookScopes:[],
  },blueprint:null,objective:null,runLimits:{maxModelRounds:20,maxRepairAttempts:5,maxDurationMs:120000},
    usage:{usedQuestions:2,usedAudio:0,usedAudioAttempts:0,usedPapers:1},audio:[],
    papers:[{paperId,title:'语法小测',questionIds:['q1','q2']}]};
  const first = {id:'q1',language:'en',category:'GRAMMAR',targetLevel:'B1',difficultyTier:2,prompt:'A ___ bird.',
    skillIds:['en.test'],materialId:null,material:null,answer:{type:'FILL_BLANK'}};
  const second = {...first,id:'q2',prompt:'Not graded yet',answer:{type:'SHORT_ANSWER'}};
  const full = {...first,answer:{...first.answer,acceptedAnswers:['blue']},explanation:'形容词修饰名词',
    difficultyReason:'easy',citations:[],levelSource:'AI_ESTIMATE',modelId:'test',promptVersion:'v1'};
  const attempt = {paperId,title:'语法小测',items:[first,second]};
  const review = {...attempt,items:[{id:'q1',reviewed:true,question:full},{id:'q2',reviewed:false,question:second}]};
  const record = {taskId,paperId,submissionId:'s1',questionId:'q1',answerType:'FILL_BLANK',userAnswer:'bluish',
    status:'GRADED' as const,score:0,isCorrect:false,timeSpentMs:45,attemptId:'att',grading:null,model:null,adapter:null,gradingError:null};
  const writes: BankAnswerSubmit[] = [];
  const records: BankSubmissionRecord[] = [record];
  const written: BankAnswerSubmit[] = [];
  let invalidOwner = true;
  let failHistory = false;
  const requests: string[] = [];
  type Args = {language?: 'en'|'ja'|'ko'; request?:{kind:string; view?:string}};
  const invoke = async (name:string, args:Args = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return {cards:[],total:0,dueCount:0,nextDueAtMs:null};
    if (name === 'local_submit_generation_subjective') {
      expect(Object.keys(args).sort()).toEqual(['language','request']);
      const request = BankAnswerSubmitSchema.parse(args.request);
      written.push(request);
      const data = {questionId:request.questionId,submissionId:request.submissionId,persistedToDb:true,status:'SUBMITTED'};
      if (written.length === 1) return {userId,language,request,data:{...data,score:1,isCorrect:true}};
      if (!records.some(row => row.submissionId === request.submissionId)) {
        records.push({...record,...request,answerType:'SHORT_ANSWER',status:'SUBMITTED',score:null,isCorrect:null,attemptId:'att3'});
      }
      return {userId,language,request,data};
    }
    if (name === 'local_submit_generation_objective') {
      expect(Object.keys(args).sort()).toEqual(['language','request']);
      const request = BankAnswerSubmitSchema.parse(args.request);
      writes.push(request);
      const data = {questionId:request.questionId,submissionId:request.submissionId,persistedToDb:true,
        isCorrect:true,score:1,correctAnswer:'blue',explanation:'形容词修饰名词'};
      if (writes.length === 1) return {userId,language,request,data:{...data,questionId:'q2',explanation:'错误回执'}};
      if (!records.some(row => row.submissionId === request.submissionId)) {
        records.push({...record,...request,isCorrect:true,score:1,attemptId:'att2'});
      }
      return {userId,language,request,data};
    }
    if (name !== 'local_generation' || !args.request) throw new Error(name);
    expect(Object.keys(args).sort()).toEqual(['language','request']);
    const {request} = args;
    requests.push(request.view ?? request.kind);
    if (request.kind === 'submissions' && failHistory) throw new Error('作答记录读取失败');
    const data = request.kind === 'list' ? (language === 'en' ? [summary] : [])
      : request.kind === 'task' ? task : request.kind === 'submissions' ? [...records]
      : request.view === 'review' ? review : attempt;
    return {userId:invalidOwner ? 'other' : userId,language,request,data};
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
      if (url.pathname.endsWith('/grade')) {
        const submissionId = url.pathname.split('/').at(-2);
        const index = records.findIndex(row => row.submissionId === submissionId);
        const grade = {score:65,maxScore:100 as const,feedback:'Review the tense',suggestions:[]};
        records[index] = {...records[index]!,isCorrect:false,score:0.65,status:'GRADED',grading:grade};
        return Response.json({submissionId,questionId:'q2',status:'GRADED',score:0.65,isCorrect:false,grading:grade,persistedToDb:true});
      }
      return Response.json([summary]);
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui:React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('出题历史');
    await wait('重新读取出题任务');
    expect(doc.body.textContent).not.toContain('B1');
    invalidOwner = false;
    await click('重新读取出题任务');
    await wait('B1 · 已完成');
    await click('B1 · 已完成');
    await wait('语法小测');
    await click('语法小测');
    await wait('bluish');
    expect(doc.body.textContent).not.toContain('形容词修饰名词');
    expect(doc.body.textContent).toContain('开始作答');
    await click('开始作答');
    expect(doc.querySelectorAll('[aria-label="提交本题答案"]')).toHaveLength(2);
    const writtenField = () => doc.querySelector<HTMLTextAreaElement>('[aria-label="主观作答"]')!;
    const submitWritten = () => act(async () => doc.querySelectorAll<HTMLButtonElement>('[aria-label="提交本题答案"]')[1]!.click());
    expect(writtenField().value).toBe('');
    const field = doc.querySelector<HTMLInputElement>('[aria-label="填空答案"]')!;
    expect(field.value).toBe('bluish');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field,' blue ');
      field.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await click('提交');
    await wait('本地判分回执');
    expect(doc.body.textContent).not.toContain('错误回执');
    expect(doc.body.textContent).not.toContain('回答正确');
    await click('提交');
    await wait('回答正确');
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({taskId,paperId,questionId:'q1',userAnswer:'blue'});
    expect(writes[1]).toEqual(writes[0]!);
    expect(writes[0]!.submissionId).not.toBe('s1');
    await act(async () => {
      const area = writtenField();
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(area,' rain ');
      area.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await submitWritten();
    await wait('本地主观题回执');
    expect(doc.body.textContent).not.toContain('判对');
    await submitWritten();
    await wait('已保存，待批改');
    expect(written[0]).toMatchObject({taskId,paperId,questionId:'q2',userAnswer:'rain'});
    expect(written[1]).toEqual(written[0]!);
    expect(doc.querySelector('[aria-label="批改主观作答"]')).toBeNull();
    await click('查看作答记录');
    await wait('我的作答 · rain');
    await click('开始作答');
    expect(writtenField().value).toBe('rain');
    await wait('已保存，待批改');
    await click('查看复盘');
    await wait('我的作答 · blue');
    await wait('形容词修饰名词');
    expect(doc.body.textContent).toContain('Not graded yet');
    expect(doc.body.textContent).toContain('暂无可用的判分记录');
    expect(doc.body.textContent).not.toContain('提交答案');
    expect(requests).toEqual(expect.arrayContaining(['list','task','attempt','submissions','review']));
    await click('日语');
    await wait('JLPT N3');
    await click('出题历史');
    await wait('当前语种还没有出题任务');
    expect(doc.body.textContent).not.toContain('bluish');
    expect(http).toHaveLength(0);
    // 完整模式重开同卷也必须先取到提交身份，不能因首次读取失败给同一答案分配新编号。
    const { BankPaperView } = await import('../../components/generation/BankPaperView.js');
    failHistory = true;
    await render(<BankPaperView userId={userId} language="en" taskId={taskId} paperId={paperId} />);
    await wait('重新读取作答记录');
    expect(doc.querySelector('[aria-label="提交本题答案"]')).toBeNull();
    failHistory = false;
    await click('重新读取作答记录');
    await wait('已作答：回答正确');
    expect(doc.querySelector<HTMLInputElement>('[aria-label="填空答案"]')?.value).toBe('blue');
    await click('提交');
    await wait('形容词修饰名词');
    expect(writes[2]).toEqual(writes[0]!);
    expect(writtenField().value).toBe('rain');
    expect(doc.querySelector('[aria-label="批改主观作答"]')).not.toBeNull();
    await submitWritten();
    expect(written[2]).toEqual(written[0]!);
    expect(records).toHaveLength(3);
    expect(http).toHaveLength(0);

    await act(async () => {
      const area = writtenField();
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(area,'another');
      area.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await submitWritten();
    await wait('已保存的作答 · rain');
    const gradeButtons = () => doc.querySelectorAll<HTMLButtonElement>('[aria-label="批改主观作答"]');
    for (let i=0; i<100 && gradeButtons().length<2; i++) await act(async () => { await Bun.sleep(10); });
    expect(gradeButtons()).toHaveLength(2);
    expect(http).toHaveLength(0);
    onlineManager.setOnline(true);
    await act(async () => gradeButtons()[0]!.click());
    await wait('65 分');
    expect(writtenField().value).toBe('another');
    expect(doc.body.textContent).toContain('已保存，待批改');
    expect(doc.body.textContent).not.toContain('判对');
    expect(gradeButtons()).toHaveLength(1);
    expect(http.map(u=>u.pathname)).toEqual([
      `/api/generation/tasks/${userId}/${taskId}/papers/${paperId}/answers/subjective/${written[0]!.submissionId}/grade`,
    ]);
    http.length = 0;

    const {useGenerationTasksQuery} = await import('../../queries/generation.js');
    function Other() {
      const rows = useGenerationTasksQuery('other','en');
      return <p>{rows.data?.[0]?.taskId}</p>;
    }
    await render(<Other />);
    await wait(taskId);
    expect(http.map(u=>u.pathname)).toEqual(['/api/generation/tasks/other']);

    const {localGeneration,localGenerationObjective,localGenerationSubjective} = await import('../generation.js');
    const saved = written[0]!;
    const grading = {score:65,maxScore:100,feedback:'Review',suggestions:[]};
    const result = {submissionId:saved.submissionId,questionId:'q2',persistedToDb:true,status:'GRADED',score:0.65,isCorrect:false,grading};
    for (const patch of [
      {score:1}, {isCorrect:true}, {submissionId:'other'}, {questionId:'other'}, {persistedToDb:false},
      {gradingError:'E_TEST'}, {status:'GRADING_FAILED'}, {status:'SUBMITTED'}, {correctAnswer:'private'},
    ]) {
      Object.defineProperty(dom.dom.window,'__TAURI__',{configurable:true,value:{core:{
        invoke:async () => ({userId,language:'en',request:saved,data:{...result,...patch}}),
      }}});
      await expect(localGenerationSubjective('en',saved)).rejects.toThrow('本地主观题回执');
    }
    const submitted = writes[0]!;
    const receipt = {userId,language:'en',request:submitted,data:{questionId:'q1',submissionId:submitted.submissionId,
      persistedToDb:true,isCorrect:true,score:1,correctAnswer:'blue',explanation:'形容词修饰名词'}};
    for (const override of [
      {userId:'other'}, {language:'ja'}, {request:{...submitted,paperId:'other'}},
      {request:{...submitted,userAnswer:'other'}}, {request:{...submitted,timeSpentMs:submitted.timeSpentMs+1}},
      {data:{...receipt.data,submissionId:'other'}}, {data:{...receipt.data,persistedToDb:false}},
      {data:{...receipt.data,score:0}}, {data:{...receipt.data,correctAnswer:''}},
    ]) {
      Object.defineProperty(dom.dom.window,'__TAURI__',{configurable:true,value:{core:{
        invoke:async () => ({...receipt,...override}),
      }}});
      await expect(localGenerationObjective('en',submitted)).rejects.toThrow('本地判分回执');
    }
    const scope = {kind:'paper',taskId,paperId,view:'attempt'} as const;
    for (const [request,data] of [
      [scope,{...attempt,items:[full]}],
      [scope,{...attempt,paperId:'wrong'}],
      [scope,{...attempt,items:[{...first,language:'ja'}]}],
      [{...scope,view:'review'},{...review,items:[{id:'q1',reviewed:false,question:full}]}],
      [{...scope,view:'review'},{...review,items:[{id:'wrong',reviewed:true,question:full}]}],
      [{kind:'task',taskId},{...task,binding:{...task.binding,userId:'other'}}],
      [{kind:'submissions',taskId,paperId},[{...record,taskId:'other'}]],
      [{kind:'submissions',taskId,paperId},[{...record,status:'GRADING_FAILED',grading:{score:0,maxScore:100,feedback:'private',suggestions:[]}}]],
    ] as const) {
      Object.defineProperty(dom.dom.window,'__TAURI__',{configurable:true,value:{core:{
        invoke:async () => ({userId,language:'en',request,data}),
      }}});
      await expect(localGeneration('en',request)).rejects.toThrow();
    }
    expect(http).toHaveLength(1);
  } finally {
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
