import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { ImportEvent } from '@lexdistill/document-model';

it('导入历史翻页、详情与待确认章节分离，离线不请求网关', async () => {
  if (process.env['LEX_IMPORT_HISTORY_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_IMPORT_HISTORY_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
        id, lessonNumber:i+1, title:'第'+(i+1)+'课', vocabularies:i ? [{id:'w',kanji:'川',kana:'かわ',chinese:'河'}] : [], grammarPoints:[],
        dialogues:[{ speaker:'A', japanese:i ? '川のそば' : '駅の前', chinese:'地点' }],
      })),
    },
  };
  const traceId = 'lesson import';
  const documentId = 'book';
  const pending = { chapterId:'first', taskId:'task', attemptId:'attempt', title:'待确认的课次', updatedAt:'2026-12-23T11:00:00.000Z' };
  const row = (sequence: number): ImportEvent => ({
    userId, traceId, sequence, documentId, jobId:'job', nodeId:'first', sessionId:null, threadId:null,
    attemptId:null, callId:null, category:'model', name:'message', occurredAt:'2026-12-23T11:00:00.000Z',
  });
  const confirmation: ImportEvent = {
    ...row(2), jobId: null, nodeId: null, category: 'directory', name: 'confirmed_saved',
  };
  let corrupt = '';
  const calls: string[] = [];
  const polls: number[] = [];
  let logState = 'initial';
  const invoke = async (name: string, { request }: {request: {kind:string; nodeId?: string; sequence?:number; after?:number; first?:number; through?:number; before?:number | null}}) => {
    calls.push(request.kind);
    if (name === 'local_textbooks') {
      if (request.kind === 'shelfTitles') return {userId,data:[{documentId:document.id, title:document.ast.title,
          kind:'legacy', language:'JA', owned:true, revision:'1'}]};
      if (request.kind === 'shelfDirectory') return {userId,data:{documentId:document.id, id:document.ast.id, title:document.ast.title, shortTitle:document.ast.shortTitle,
          kind:'legacy', language:'JA', level:'N5', publisher:null, owned:true, revision:'1', matches:[],
          nodes:document.ast.lessons.map(({id,title}) => ({id,title,kind:'lesson',parentId:null}))}};
      if (request.kind === 'readLesson') return {userId,data:{nodeId:request.nodeId,counts:null,
        document:{...document,ast:{...document.ast,lessons:document.ast.lessons.filter(l=>l.id===request.nodeId)}}}};
      if (request.kind === 'pending') return {userId,data:{ documentId:corrupt === 'pending' ? 'wrong' : documentId, requests:[pending] }};
      if (request.kind === 'position') return {userId,data:{documentId,locator:null}};
      if (request.kind === 'slots') return {userId,data:{documentId,slots:[]}};
      if (request.kind === 'annotationPage') return {userId,data:{documentId,before:null,annotations:[],hasMore:false}};
      if (request.kind === 'growth') return {userId,data:{documentId,chapterId:'first',history:[],
        summary:{independentAttempts:0,revisionAttempts:0,ungradedAttempts:0,groups:[]}}};
    }
    expect(name).toBe('local_import_history');
    const result = (data:unknown) => ({userId:corrupt==='owner' ? 'wrong':userId,source:'file',data});
    if (request.kind === 'events') {
      const after = request.after!;
      polls.push(after);
      if (logState === 'pruned') {
        if (after) return result({traceId,after,reset:true});
        return result({traceId,after,through:208,page:{events:[row(208)],cursor:208}});
      }
      if (after >= 204) {
        expect(request.first).toBe(1);
        expect(request.through).toBeNull();
        const events = logState === 'appended' && after === 204 ? [row(205),row(206),row(207)] : [];
        const cursor = events.at(-1)?.sequence ?? after;
        return result({traceId,after,through:cursor,page:{events,cursor}});
      }
      if (after === 200) expect(request.through).toBe(204);
      const events = after ? [row(204)] : Array.from({length:200},(_,i)=>row(i+1));
      if (corrupt==='trace') events[0]!.traceId = 'another';
      if (corrupt==='duplicate') events[1]!.sequence = 1;
      if (corrupt==='leak') events[0]!.detail = {text:'must not leak'};
      return result({traceId,after,through:204,page:{events,cursor:corrupt==='cursor'? 0 : after ? 204 : 200}});
    }
    if (request.kind === 'history') {
      const events = request.before ? [confirmation] : Array.from({length:30},(_,i)=>row(40-i));
      if (!request.before) events[1]!.name = 'failed';
      if (corrupt==='book') events[0]!.documentId = 'other';
      if (corrupt==='detail-in-list') events[1]!.detail = {text:'不应预加载'};
      return result({documentId,before:request.before,events,hasMore:!request.before});
    }
    if (request.kind === 'detail' && request.sequence === 2) return result({
      ...confirmation,
      detail: {
        entries: [{id: 'first', level: 'lesson', title: '第一课', startPage: 2, endPage: 4, sortOrder: 1}],
        receipt: {documentId, title: '散步日语', lessonCount: 1, totalEntries: 1, minPage: 2, maxPage: 4},
      },
    });
    if (request.kind === 'detail') return result({
      ...row(corrupt==='detail' ? 88 : request.sequence!), detail:{text: '对应的单条回复'},
    });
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
  const render = (ui:React.ReactNode) => act(async () => dom.root.render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
  try {
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(url),'http://localhost').pathname;
      http.push(path);
      if (path.endsWith('/active')) return Response.json({active:true});
      if (path.includes('another-user')) return Response.json({cursor:0,events:[]});
      throw new Error('unexpected HTTP');
    },{preconnect:original.preconnect});
    const {requestImportMonitor,usePendingChapters,useImportMonitorQuery} = await import('../../queries/textbook-import-monitor.js');
    const {default:LocalTextbooks} = await import('../../components/review/LocalTextbooks.js');
    const data = await requestImportMonitor(userId,traceId);
    expect(data.cursor).toBe(204);
    expect(data.events).toHaveLength(201);
    for (corrupt of ['owner','trace','duplicate','cursor','leak']) {
      await expect(requestImportMonitor(userId,traceId)).rejects.toThrow();
    }
    corrupt='book';
    await render(<LocalTextbooks userId={userId} language="ja"/>);
    await see('散步日语');
    await click('散步日语');
    await see('导入记录');
    expect(calls).not.toContain('history');
    await click('导入记录');
    await see('待确认的课次');
    await see('重新读取记录');
    expect(doc.body.textContent).not.toContain('核对待确认请求');
    corrupt='detail-in-list';
    await click('重新读取记录');
    await wait(() => calls.filter(c => c === 'history').length === 2 && !!doc.body.textContent?.includes('重新读取记录'));
    expect(calls).not.toContain('detail');
    corrupt='detail';
    await click('重新读取记录');
    await see('更早记录');
    expect(doc.querySelectorAll('section[aria-label="教材导入记录"] h5')).toHaveLength(1);
    await see('第1课 · 2026-12-23');
    await see('失败原因');
    expect(calls).not.toContain('detail');
    await act(async()=>doc.querySelector('summary')!.click());
    await see('重试详情');
    expect(doc.body.textContent).not.toContain('对应的单条回复');
    corrupt='';
    await click('重试详情');
    await see('对应的单条回复');
    await click('更早记录');
    await wait(() => calls.filter(c => c === 'history').length === 4 &&
      doc.querySelectorAll('section[aria-label="教材导入记录"] summary').length === 1);
    expect(doc.body.textContent).not.toContain('更早记录');
    expect(doc.querySelectorAll('section[aria-label="教材导入记录"] summary')).toHaveLength(1);
    const saved = doc.querySelector('section[aria-label="教材导入记录"] summary')!;
    expect(saved.textContent).toContain('教材目录已保存');
    await act(async () => (saved as HTMLElement).click());
    await see('《散步日语》共 1 个提取部分，PDF 第 2–4 页');
    await click('较新记录');
    await wait(() => doc.querySelectorAll('section[aria-label="教材导入记录"] summary').length === 30);
    expect(http).toEqual([]);
    onlineManager.setOnline(true);
    function Status() {
      const { query }=usePendingChapters(documentId);
      return <span>{query.isError?'拒绝错误章节':query.data?.active?'任务仍在运行':'读取中'}</span>;
    }
    corrupt='pending';
    await render(<Status/>);
    await see('拒绝错误章节');
    corrupt='';
    await act(async()=>{await client.invalidateQueries();});
    await see('任务仍在运行');
    expect(http).toEqual(['/api/documents/'+userId+'/textbook-pending/book/active']);
    const originalStream = globalThis.EventSource;
    const streams: TestStream[] = [];
    class TestStream extends EventTarget {
      closed = false;
      constructor(readonly url: string) { super(); streams.push(this); }
      close() { this.closed = true; }
    }
    Object.defineProperty(globalThis, 'EventSource', { value: TestStream, configurable: true });
    try {
      function Live() {
        const query = useImportMonitorQuery(userId, traceId, true);
        return <p>{query.data?.cursor} · {query.data?.warning} · {query.data?.events.length} 条</p>;
      }
      await render(<Live/>);
      await wait(()=>streams.length === 1);
      const live=streams[0]!;
      polls.length = 0;
      expect(live.url.endsWith('/events?after=204')).toBe(true);
      const send = (name:string, data:string) => live.dispatchEvent(new MessageEvent(name,{data}));
      await act(async()=>{
        send('monitor.event', JSON.stringify({ ...row(206), userId:'foreign' }));
        send('monitor.event', JSON.stringify(row(205)));
        send('monitor.warning', JSON.stringify({ warning: '记录不完整' }));
      });
      await wait(()=>!client.isFetching());
      await see('205 · 记录不完整');
      expect(polls.length).toBeGreaterThan(0);
      expect(polls.every(after => after === 204)).toBe(true);
      logState = 'appended';
      await act(async () => {
        // SSE skipped 206. It must not advance the on-disk cursor to 207.
        send('monitor.event', JSON.stringify(row(207)));
        await client.invalidateQueries({queryKey:['textbook-import-monitor',userId,traceId],exact:true});
      });
      await see('207 · 记录不完整 · 204 条');
      expect(polls.at(-1)).toBe(204);
      await act(async () => {
        send('monitor.warning', JSON.stringify({ warning: { text: '不应显示' } }));
        send('monitor.warning', 'bad-json');
      });
      await wait(() => !client.isFetching());
      expect(doc.body.textContent).toContain('207 · 记录不完整');
      expect(polls.at(-1)).toBe(207);
      logState = 'pruned';
      await act(async () => {
        await client.invalidateQueries({queryKey:['textbook-import-monitor',userId,traceId],exact:true});
      });
      await see('208 · 记录不完整 · 1 条');
      expect(polls.slice(-2)).toEqual([207,0]);
      await render(null);
      expect(live.closed).toBe(true);
    } finally {
      Object.defineProperty(globalThis,'EventSource',{value:originalStream, configurable:true});
    }
    await requestImportMonitor('another-user',traceId);
    expect(http.at(-1)).toBe('/api/documents/another-user/textbook-imports/lesson%20import');
  } finally {
    await act(async()=>dom.root.render(null));
    client.clear();
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
  }
},20000);
