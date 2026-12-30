import type { TextbookRead, TextbookWrite } from '../textbook-request.js';
import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('断网作答校验回执，原请求重试后可修改或另起一轮，待核对题与公共教材只读', async () => {
  if (process.env['LEX_EXERCISE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_EXERCISE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const documentId = 'practice', chapterId = 'lesson', language = 'en';
  const exercise = {
    chapterId, source:'TEXTBOOK', leftJson:null, rightJson:null, difficultyTier:2, difficultyReason:'meaning',
    explanation:null, gradingNotes:null, printedKeyJson:null, optionsJson:null, answerJson:null,
  };
  let slotReads = 0;
  const directories: string[] = [];
  const titles: string[] = [];
  const book = {
    id:documentId, owned:true, kind:'stored', language, title:'Practice book', sourceFingerprint:'a'.repeat(64),
    chapters:[{id:chapterId,title:'Home',order:1,kind:'lesson',status:'ready',startPage:1,endPage:10,
      tocEntries:[{id:chapterId,level:'lesson',title:'Home',startPage:1},
        {id:'bridge',level:'section',title:'桥边对话',parentId:chapterId,startPage:9}]}],
    articles:[], sentences:[], grammar:[], vocabulary:[], materials:[],
    exercises:[
      {...exercise,id:'pick',prompt:'Pick a waterway',type:'CHOICE',optionsJson:'["river","tree"]',answerJson:'"river"'},
      {...exercise,id:'fill',prompt:'Fill',type:'FILL_BLANK',answerJson:'"unverified"'},
      {...exercise,id:'translate',prompt:'Translate',type:'TRANSLATION',gradingNotes:'meaning'},
    ],
  };
  const writes: Extract<TextbookWrite,{kind:'submitExercise'}>[] = [];
  let reads = 0;
  const invoke = async (name:string, {request}:{request: TextbookRead | TextbookWrite}) => {
    if (name === 'local_textbook_write' && request.kind === 'submitExercise') {
      writes.push(request);
      const {exercise,answer,previousAttemptId,requestId,timeSpentMs} = request.input;
      const rubricVersion = 'textbook-grade-v1';
      const now = new Date().toISOString();
      const attempt = {
        id:'saved-'+writes.length,itemId:exercise.id,answer,attemptNo:previousAttemptId ? 2 : 1,
        previousAttemptId:previousAttemptId ?? null,submissionKind:previousAttemptId ? 'REVISION' : 'INDEPENDENT',
        status:'GRADED',temporary:false,model:null,adapter:null,gradingErrorCode:null,timeSpentMs:timeSpentMs ?? null,
        snapshot:{documentId,chapterId,chapterTitle:'Home',language,exercise,knowledge:[],rubricVersion},
        grading:{score:previousAttemptId ? 100 : 0,maxScore:100,feedback:'Checked',suggestions:[]},
        submittedAt:now,gradedAt:now,rubricVersion,
      };
      return {userId,data:{requestId:writes.length === 1 ? 'wrong' : requestId,attempt}};
    }
    if (name !== 'local_textbooks') throw new Error(name);
    const shared = {...book,id:'public',title:'Public book',owned:false};
    if (request.kind === 'shelfTitles') {
      titles.push(request.language);
      return { userId, data: [book, shared].map(({ id, title, owned }) => ({
        documentId: id, title, owned, language: 'EN', kind: 'stored', revision: '1',
      })) };
    }
    if (request.kind === 'shelfDirectory') {
      directories.push(request.documentId);
      const { id, title, owned } = request.documentId === 'public' ? shared : book;
      return { userId, data: {
        documentId:id, id, title, shortTitle:title, kind:'stored', language:'EN', level:'', publisher:null,
        nodes:[{id:chapterId,title:'Home',kind:'lesson',parentId:null}], matches:[], owned,
        revision: directories.length === 1 ? 'wrong' : '1',
      } };
    }
    if (request.kind === 'readLesson') return {userId,data:{
      nodeId:request.nodeId, counts:{lines:0,vocabularies:0,knowledgePoints:0,exercises:3},
      document:request.documentId === 'public' ? shared : book,
    }};
    if (request.kind === 'growth') {
      reads++;
      return {userId,data:{documentId,chapterId,history:[],
        summary:{independentAttempts:0,revisionAttempts:0,ungradedAttempts:0,groups:[]}}};
    }
    if (request.kind === 'annotationPage') return {userId,data:{documentId:request.documentId,before:null,annotations:[],hasMore:false}};
    if (request.kind === 'position') return {userId,data:{documentId:request.documentId,locator:null}};
    if (request.kind === 'slots') slotReads++;
    throw new Error(request.kind);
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
      throw new Error('离线教材不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { default: LocalTextbooks } = await import('../../components/review/LocalTextbooks.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalTextbooks userId={userId} language={language} />
    </QueryClientProvider>));
    await see('Public book');
    expect(titles).toEqual(['en']);
    expect(directories).toEqual([]);
    await click('Public book');
    await see('重新读取目录');
    expect(doc.body.textContent).not.toContain('Pick a waterway');
    await click('重新读取目录');
    await see('Pick a waterway');
    expect(doc.body.textContent).toContain('原书第 1–10 页');
    expect(doc.body.textContent).toContain('桥边对话 · 第 9 页');
    expect(slotReads).toBe(0);
    expect(doc.body.textContent).not.toContain('检查答案');
    const cachedPublicDirectory = () => client.getQueryCache().getAll().some(query =>
      query.queryKey.includes('directory') && query.queryKey.includes('public'));
    expect(cachedPublicDirectory()).toBe(true);
    await click('Practice book');
    await see('检查答案');
    expect(directories).toEqual(['public', 'public', 'practice']);
    await wait(() => !cachedPublicDirectory());
    expect(doc.body.textContent).toContain('待核对');
    expect(doc.body.textContent).not.toContain('unverified');
    expect(doc.body.textContent).not.toContain('请求 AI 批改');
    await click('作答历史与成长');
    await see('本章尚无正式提交记录');
    await click('Btree');
    await click('检查答案');
    await see('重试请求');
    expect(reads).toBe(1);
    expect(doc.body.textContent).not.toContain('已保存第');
    await click('重试请求');
    await see('已保存第 1 次作答');
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0]?.input.answer).toEqual(['tree']);
    expect(writes[0]?.input).not.toHaveProperty('model');
    await click('修改后再答');
    await click('Ariver');
    await click('检查答案');
    await see('已保存第 2 次作答');
    expect(writes[2]?.input.previousAttemptId).toBe('saved-2');
    expect(writes[2]?.input.answer).toEqual(['river']);
    await click('开始新一轮练习');
    await click('Btree');
    await click('检查答案');
    await see('已保存第 1 次作答');
    expect(writes[3]?.input.previousAttemptId).toBeUndefined();
    expect(writes[3]?.input.requestId).not.toEqual(writes[0]?.input.requestId);
    expect(writes).toHaveLength(4);
    await wait(() => reads === 4);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
