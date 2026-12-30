import type { TextImportRequest, TextbookRead, TextbookWrite } from '../textbook-request.js';
import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线教材恢复已保存课次并拒绝错档案、错教材和错章节，不请求网关', async () => {
  if (process.env['LEX_TEXTBOOK_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_TEXTBOOK_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const document = {
    id: 'book', owned: true, kind: 'legacy', ast: {
      id: 'canonical', language: 'JA', title: '散步日语', shortTitle: '散步',
      lessons: ['first','second'].map((id,i) => ({
        id, lessonNumber:i+1, ...(i ? {startPage:8,endPage:10} : {}), title:'第'+(i+1)+'课', vocabularies:i ? [{id:'w',kanji:'川',kana:'かわ',chinese:'河'}] : [], grammarPoints:[],
        dialogues:[{ speaker:'A', japanese:i ? '川のそば' : '駅の前', chinese:'地点' }],
      })),
    },
  };
  const opened: string[] = [];
  let growthReads = 0;
  let wrongExposure = true;
  let slotReads = 0;
  let wrongNotes = true;
  let wrongCursor = true;
  const notePages: (string | null)[] = [];
  let failRefresh = false;
  let wrongOwner = true;
  let importCount = 0;
  const taskId = 'import_text_602cb56c-f56f-4e97-b354-f4fe065ed904';
  const pasted = 'A：こんにちは（你好）';
  const writes: TextbookWrite[] = [];
  const quizCalls:string[]=[];
  let problem='lost';
  let saved: Record<string, unknown> | undefined;
  let wrongPosition = true;
  let wrongChapter = true;
  const invoke = async (name: string, args: { request?: TextImportRequest | TextbookRead | TextbookWrite; language?:string } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_progress') return progressFixture(args.language === 'en' ? 'en' : 'ja');
    if (name === 'local_import_text') {
      if (!args.request || !('text' in args.request)) throw new Error('缺少导入文本');
      const { requestId } = args.request;
      expect(args.request).toEqual({requestId, filename:'未命名.txt', text:pasted});
      importCount++;
      if (importCount === 1) throw new Error('写入中断');
      return { userId:importCount===2 ? 'other' : userId, data:{
        requestId:importCount===3 ? 'other' : requestId, taskId, documentId:'doc_text_'+'a'.repeat(64),
        title:'未命名', language:'ja', lessons:1, filename:'未命名.txt',
      }};
    }
    if (args.request && !('kind' in args.request)) throw new Error('教材请求缺少类型');
    if (name === 'local_textbook_write') {
      const request = args.request;
      if (!request || !('documentId' in request) || typeof request.documentId !== 'string') throw new Error('缺少文档');
      if (request.kind === 'lessonQuiz') {
        const {requestId}=request;
        quizCalls.push(requestId);
        expect(request).toEqual({kind:'lessonQuiz',requestId,language:'ja',documentId:'book',lessonId:'second',count:5});
        if (problem==='lost') throw new Error('保存结果未收到');
        const q={id:'first',type:'FILL_IN_BLANK',prompt:'河',content:'川の読み方',correctAnswer:'かわ',
          explanation:'川',testedSkillId:'jp.vocab.review',difficultyTier:2};
        return {userId:problem==='owner'?'other':userId,data:{requestId:problem==='id'?'bad':requestId,
          language:problem==='lang'?'ko':'ja',documentId:'book',lessonId:problem==='lesson'?'first':'second',
          bookTitle:'散步日语',lessonTitle:'第2课',collectionId:'pcol_lesson_'+requestId,
          questions:[q,{...q,id:'other',type:'TRANSLATION'}],objectiveIds:problem==='pool'?[]:[q.id]}};
      }
      if (request.kind === 'recordExposures') {
        expect(request).toEqual({kind:'recordExposures',documentId:'book',lessonId:'second',language:'ja',
          terms:[{headword:'川',reading:'かわ'}]});
        const language = wrongExposure ? 'ko' : 'ja';
        wrongExposure = false;
        return {userId,data:{documentId:'book',lessonId:'second',language,skipped:true,recorded:0}};
      }
      if (request.kind !== 'savePosition' && request.kind !== 'annotate') throw new Error('错误的写入命令');
      writes.push(request);
      const write = request;
      if (write.kind === 'savePosition') {
        return { userId, data:{documentId:write.documentId,locator:write.locator,revision:'newer'} };
      }
      saved = { ...write.input, id:'ann_'+write.requestId,documentId:write.documentId,userId,
        createdAt:new Date().toISOString(),createdBy:'USER',startOffset:0,endOffset:0 };
      if (writes.filter(x=>x.kind==='annotate').length === 1) return {userId,data:{...saved,userId:'other'}};
      return {userId,data:saved};
    }
    if (name !== 'local_textbooks') throw new Error(name);
    switch (args.request?.kind) {
      case 'shelfTitles': {
        const owner = wrongOwner ? 'foreign' : userId;
        wrongOwner = false;
        return {userId:owner, data:args.request.language === 'ja' ? [{documentId:document.id, title:document.ast.title,
          kind:'legacy', language:'JA', owned:true, revision:'1'}] : []};
      }
      case 'shelfDirectory': {
        return {userId, data:{documentId:document.id, id:document.ast.id, title:document.ast.title, shortTitle:document.ast.shortTitle,
          kind:'legacy', language:'JA', level:'N5', publisher:null, owned:true, revision:'1', matches:[],
          nodes:document.ast.lessons.map(({id,title}) => ({id,title,kind:'lesson',parentId:null}))}};
      }
      case 'readLesson': {
        const {documentId, nodeId} = args.request;
        opened.push(documentId + '/' + nodeId);
        const wrong = opened.length === 2;
        return {userId, data:{nodeId, counts:null, document:{...document, id:opened.length === 1 ? 'other' : documentId,
          ast:{...document.ast,lessons:document.ast.lessons.filter(l=>l.id===(wrong ? 'first' : nodeId))},textImport:{
            taskId,filename:'散步日语.md',lessons:2,createdAt:'2026-12-27T00:00:00.000Z',
          }}}};
      }
      case 'growth': {
        growthReads++;
        expect(args.request).toEqual({kind:'growth',documentId:'book',chapterId:'second'});
        return {userId,data:{documentId:'book',chapterId:growthReads===1?'first':'second',history:[],
          summary:{independentAttempts:0,revisionAttempts:0,ungradedAttempts:0,groups:[]}}};
      }
      case 'slots': slotReads++; throw new Error('阅读单课不应查询全书目录');
      case 'annotationPage': {
        const { before } = args.request;
        notePages.push(before?.id ?? null);
        if (failRefresh) throw new Error('读取失败');
        const note = {
          id:'note-30',documentId:'book',userId:wrongNotes ? 'other' : userId,kind:'VOCAB',
          quote:wrongNotes ? '他人的摘录' : '川',note:'我的河流笔记',startOffset:0,endOffset:1,
          pageNumber:9,createdAt:'2026-12-01',createdBy:'USER',
        };
        wrongNotes = false;
        if (before) {
          const echo = wrongCursor ? null : before;
          wrongCursor = false;
          return {userId,data:{documentId:'book',before:echo,hasMore:false,
            annotations:[{...note,id:'note-00',note:'最早一页的摘录'}]}};
        }
        const items = Array.from({length:29},(_,i)=>({...note,id:'note-'+String(29-i).padStart(2,'0'),note:'另一条'}));
        return {userId,data:{documentId:'book',before,hasMore:true,
          annotations:[...(saved ? [saved] : []),note,...items].slice(0,30)}};
      }
      case 'position': {
        const documentId = wrongPosition ? 'other' : 'book';
        wrongPosition = false;
        return {userId, data:{documentId,revision:'initial',locator:{lessonId:'second', page:8}}};
      }
      case 'chapter': {
        const nodeId = wrongChapter ? 'first' : args.request.nodeId;
        wrongChapter = false;
        return {userId, data:{document,nodeId,readAt:new Date().toISOString(),counts:null}};
      }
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
      throw new Error('离线教材不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<LocalReview />);
    await see('这个语种还没有卡片');
    await click('本地教材');
    await see('暂时无法读取已保存教材');
    expect(doc.body.textContent).not.toContain('散步日语');
    await click('重新读取教材');
    await see('散步日语');
    await click('粘贴课文');
    const area = doc.querySelector('textarea[aria-label="课文正文"]') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(area,pasted);
      area.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    for (const message of ['写入中断','导入回执','导入回执']) {
      const before=importCount;
      await click('导入文本');
      await wait(() => importCount>before && !!doc.body.textContent?.includes(message));
      expect(area.value).toBe(pasted);
      expect(doc.body.textContent).not.toContain('已导入《未命名》');
    }
    await click('导入文本');
    await see('已导入《未命名》');
    expect(area.value).toBe('');
    expect(opened).toEqual([]);
    await click('散步日语');
    await see('阅读位置读取失败');
    expect(opened).toEqual([]);
    expect(doc.body.textContent).not.toContain('駅の前');
    await click('重新读取位置');
    for (const attempt of [1,2]) {
      await wait(() => opened.length === attempt && !!doc.body.textContent?.includes('重新读取正文'));
      expect(doc.body.textContent).not.toContain('駅の前');
      await click('重新读取正文');
    }
    await see('川のそば');
    expect(opened).toEqual(['book/second','book/second','book/second']);
    await click('导入记录');
    await see('散步日语.md');
    expect(doc.body.textContent).toContain('2 课');
    await click('收起导入记录');
    await see('原书第 8–10 页');
    await see('重新读取批注');
    expect(doc.body.textContent).not.toContain('他人的摘录');
    expect(slotReads).toBe(0);
    await click('重新读取批注');
    await see('我的河流笔记');
    await see('第 9 页');
    expect(growthReads).toBe(0);
    await click('更早批注');
    await see('重新读取批注');
    expect(doc.body.textContent).not.toContain('最早一页的摘录');
    expect(doc.body.textContent).not.toContain('我的河流笔记');
    await click('重新读取批注');
    await see('最早一页的摘录');
    expect(notePages).toEqual([null,null,'note-01','note-01']);
    await click('较新批注');
    await see('我的河流笔记');
    await click('记录本章相遇词');
    await see('相遇词回执');
    await click('记录本章相遇词');
    await see('今天已记录本章相遇词');
    await click('作答历史与成长');
    await see('作答历史读取失败');
    expect(doc.body.textContent).not.toContain('本章尚无正式提交记录');
    await click('重新读取');
    await see('本章尚无正式提交记录');
    failRefresh = true;
    const { QUERY_KEYS } = await import('../../queries/query-keys.js');
    await act(async () => { await client.invalidateQueries({ queryKey: QUERY_KEYS.ANNOTATIONS }); });
    await see('批注刷新失败');
    expect(doc.body.textContent).toContain('我的河流笔记');
    await click('针对本课出题');
    await see('保存结果未收到');
    for(problem of ['owner','id','lang','lesson','pool']){
      const n=quizCalls.length;
      await click('针对本课出题');
      await wait(()=> quizCalls.length>n && doc.body.textContent?.includes(problem === 'owner' ? '保存回执' : '组题回执')===true);
      expect(doc.body.textContent).not.toContain('川の読み方');
    }
    problem='ok';
    await click('针对本课出题');
    await see('川の読み方');
    expect(new Set(quizCalls).size).toBe(1);
    expect(doc.body.textContent).not.toContain('朗读题干');
    expect(doc.body.textContent).not.toContain('询问导师');
    failRefresh = false;
    await click('更早批注');
    await see('最早一页的摘录');
    const pagesBeforeSwitch = notePages.length;
    await click('第1课');
    await see('駅の前');
    expect(doc.body.textContent).not.toContain('原书第 8–10 页');
    expect(slotReads).toBe(0);
    expect(doc.body.textContent).toContain('最早一页的摘录');
    expect(notePages).toHaveLength(pagesBeforeSwitch);
    expect(doc.body.textContent).not.toContain('川の読み方');
    expect(doc.body.textContent).not.toContain('川のそば');
    expect(doc.body.textContent).not.toContain('今天已记录本章相遇词');
    expect(doc.body.textContent).not.toContain('本章尚无正式提交记录');
    expect(writes).toHaveLength(0);
    await click('记住本章');
    await see('已记住本章');
    expect(writes[0]).toMatchObject({kind:'savePosition',documentId:'book',expected:'initial',locator:{lessonId:'first'}});
    failRefresh = false;
    const body = doc.querySelector('[aria-label="本章正文"]');
    if (!body) throw new Error('缺少课文');
    const range = doc.createRange();
    range.selectNodeContents(body);
    const selection = dom.dom.window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    await act(async () => { body.dispatchEvent(new dom.dom.window.MouseEvent('mouseup',{bubbles:true})); });
    await see('保存批注');
    await click('保存批注');
    await see('批注回执');
    await click('保存批注');
    await see('批注已保存');
    await see('我的河流笔记');
    expect(doc.body.textContent).not.toContain('最早一页的摘录');
    const annotations = writes.filter(write => write.kind === 'annotate');
    expect(annotations).toHaveLength(2);
    expect(annotations[0]?.requestId).toBeTruthy();
    expect(annotations[1]?.requestId).toBe(annotations[0]?.requestId);
    expect(annotations[0]?.input.quote).toContain('駅の前');
    await click('英语');
    await see('CET');
    await click('本地教材');
    await see('当前语种还没有教材');
    expect(doc.body.textContent).not.toContain('駅の前');
    expect(doc.body.textContent).not.toContain('我的河流笔记');
    const { useSavedTextbookContent } = await import('../../queries/textbook-import-monitor.js');
    const { Button } = await import('../../components/ui/button.js');
    function Monitor() {
      const query = useSavedTextbookContent(userId, 'book', 'second', true);
      return query.isError ? <Button onClick={() => void query.refetch()}>重新读取章节</Button> : <p>{query.data?.title}</p>;
    }
    await render(<Monitor />);
    await see('重新读取章节');
    expect(doc.body.textContent).not.toContain('第1课');
    await click('重新读取章节');
    await see('第2课');
    const savedKey = ['textbook-saved-content', userId, 'book', 'second'];
    await render(<><Monitor /><Monitor /></>);
    expect(client.getQueryCache().find({ queryKey: savedKey })?.getObserversCount()).toBe(2);
    await render(<Monitor />);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(client.getQueryData(savedKey) !== undefined).toBe(true);
    await render(null);
    await wait(() => client.getQueryState(savedKey) === undefined);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
