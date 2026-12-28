import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { AgentAdapter, AgentInput, AgentSession, CreateSessionOptions } from '@lexdistill/agent-runtime';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { ToolRegistry } from '@lexdistill/tool-core';
import { TextbookPipelineJobRegistry } from '../application/pipeline-job-runner.js';
import { createPdfImportRoutes } from '../http/pdf-import-routes.js';
import { LibraryProposeTocTool } from '../tools/library-propose-toc-tool.js';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import type { GatewayDeps } from '../../../composition/gateway-deps.js';
import { fixturePdf } from './textbook-pipeline-fixtures.js';
import { harnessInjection, type ChapterScript } from './agentpool-pipeline-harness.js';
import { requiredContent } from './textbook-pipeline-fixtures.js';
import type { McpChapterScope } from '../mcp/textbook-mcp-scope.js';

let tocRpcSeq = 0;
async function submitScope(scope: McpChapterScope, kind: 'grammar' | 'vocabulary' | 'exercises' | 'articles', raw: unknown) {
  const result = await scope.submission.execute(kind, raw, `toc-${++tocRpcSeq}`);
  if (!result.ok) throw result.error;
}
async function submitRequiredScope(scope: McpChapterScope) {
  for (const kind of ['grammar', 'vocabulary', 'exercises'] as const) {
    await submitScope(scope, kind, requiredContent[kind]);
  }
}
async function scopeArticleDefault(scope: McpChapterScope) {
  await submitScope(scope, 'articles', { items: [{ text: '单元正文' }] });
}
import { pinProcessToTestRuntime, testRuntimeDir } from './pdf-test-runtime.js';
import { SaveTextbookOutlineResultSchema } from '@lexdistill/document-model';

pinProcessToTestRuntime();
const repos: DrizzleLearnerRepository[] = [];
const sources: string[] = [];
afterEach(async () => { for (const repo of repos.splice(0)) repo.getRawDb().close(); for(const path of sources.splice(0)) await unlink(path); });
const entries = [{title:'入门课',level:'lesson',startPage:1},{title:'发音',level:'section',parentIndex:0,startPage:1},{title:'会话',level:'section',parentIndex:0,startPage:2}];
function harness(proposal: unknown = {entries, tocEndPage:2, pageOffset:2}, supportsFiles = true, firstDelay = 0) {
  const repo = new DrizzleLearnerRepository(':memory:'); repos.push(repo);
  const tool = new LibraryProposeTocTool(), toolRegistry = new ToolRegistry(); toolRegistry.register(tool);
  let input: AgentInput | undefined, options: CreateSessionOptions | undefined, filePath = '', pageCount = 0, closed = 0, closedWhileFileExisted = false;
  const adapter: AgentAdapter = {
    id:'mock-file-reader',name:'Controlled PDF directory reader',supportsLocalFileInput:()=>supportsFiles,
    createSession: async opts => {
      options=opts;
      const session: AgentSession = {sessionId:opts.sessionId,
        async *send(turn) {
          input=turn; filePath=/^当前文件：(.*)$/m.exec(turn.message)?.[1] ?? '';
          pageCount=(await PDFDocument.load(await Bun.file(filePath).bytes())).getPageCount();
          if (firstDelay) await Bun.sleep(firstDelay);
          if (proposal !== null) {
            const result=await tool.execute(proposal as never,{sessionId:opts.sessionId,userId:opts.userId,callId:'proposal'});
            yield {type:'TOOL_CALL_COMPLETED',callId:'proposal',result};
            if(!result.ok){yield {type:'ERROR',error:result.error};return;}
          }
          yield {type:'COMPLETED'};
        },
        close:async()=>{closed++;closedWhileFileExisted=existsSync(filePath);return ok(undefined);},
        interrupt:async()=>ok(undefined),submitToolResult:async()=>ok(undefined),submitApproval:async()=>ok(undefined),steer:async()=>ok(undefined),
      }; return ok(session);
    },resumeSession:async()=>err(new BusinessError('E_NOT_FOUND','无历史会话','AGENT_RUNTIME')),
  };
  // The HTTP route only consumes these real domain dependencies; no provider or network mock is installed globally.
  const pipelineJobs = new TextbookPipelineJobRegistry();
  const seen: number[][] = [];
  const script: ChapterScript = async (scope, job) => {
    seen.push(job.pdfFile!.originalPages);
    const groups = [...job.pageTexts!].map(([page, text]) => ({ page, kind: 'articles', count: 1, anchors: [text] }));
    const plan = await scope.submission.execute('inventory', { groups }, 'inventory');
    if (!plan.ok) throw plan.error;
    const result = await scope.submission.execute('articles', { items: groups.map(group => ({ text: group.anchors[0] })) }, 'pages');
    if (!result.ok) throw result.error;
  };
  const content = harnessInjection(repo, new Map([['toc-1', script], ['toc-2', script]]));
  const deps={repo,server:{agentAdapter:adapter,toolRegistry,pipelineJobs}} as GatewayDeps;
  const app=createPdfImportRoutes(deps, { poolDriver: content.driver, onChapterScope: content.extra.onChapterScope });
  async function post(count:number,start?:number,end?:number,timeouts?:unknown) {
    const body=new FormData();body.set('file',new File([new Uint8Array(await fixturePdf(count))],'directory.pdf',{type:'application/pdf'}));
    if(start!==undefined)body.set('startPage',String(start));if(end!==undefined)body.set('endPage',String(end));
    if(timeouts !== undefined) body.set('timeouts',JSON.stringify(timeouts));
    body.set('model','test-small-model');body.set('effort','low');
    return app.request('/api/documents/owner/extract-toc-llm',{method:'POST',body,headers:{'X-Textbook-Trace':'file-directory'}});
  }
  return {repo,tool,app,post,pipelineJobs,seen,get input(){return input;},get options(){return options;},get filePath(){return filePath;},get pageCount(){return pageCount;},get closed(){return closed;},get closedWhileFileExisted(){return closedWhileFileExisted;}};
}
describe('目录裁剪 PDF HTTP 闭环',()=>{
  it('未指定范围裁剪前 30 页；只开放目录工具；不发图片附件；结束后删除文件',async()=>{
    const h=harness(),response=await h.post(35);expect(response.status).toBe(200);
    const value=await response.json();expect(value.tocEndPage).toBe(2);expect(value.pageOffset).toBe(2);expect(value.entries[1].parentId).toBe('toc-1');
    expect(h.pageCount).toBe(30);expect(h.input?.attachments).toBeUndefined();expect(h.input).not.toHaveProperty('turnOptions');
    expect(h.options?.tools?.map(item=>item.name)).toEqual(['library.propose_toc']);expect(h.options?.model).toBe('test-small-model');expect(h.options?.effort).toBe('low');expect(h.options).not.toHaveProperty('sandboxMode');expect(h.options).not.toHaveProperty('workingDirectory');
    expect(h.closed).toBe(1);expect(h.closedWhileFileExisted).toBe(true);expect(existsSync(h.filePath)).toBe(false);
  },30000);
  it('不足 30 页取实际页数；显式目录范围取指定页而非默认窗',async()=>{
    const short=harness();expect((await short.post(4)).status).toBe(200);expect(short.pageCount).toBe(4);
    const selected=harness({entries,tocEndPage:33});expect((await selected.post(40,31,33)).status).toBe(200);expect(selected.pageCount).toBe(3);expect(selected.input?.message).toContain('物理页 31、32、33');
  },30000);
  it('父子层级经草稿、目录保存、章节暂存贯通到 SQLite',async()=>{
    const h=harness(),response=await h.post(5),proposal=await response.json();
    const filePath=join(testRuntimeDir(),`toc-source-${crypto.randomUUID()}.pdf`); sources.push(filePath); await writeFile(filePath,await fixturePdf(5));
    const saved=await h.app.request('/api/documents/owner/textbook-outline',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filePath,title:'层级教材',language:'ja',tocEntries:proposal.entries.map((entry:{startPage:number})=>({...entry,startPage:entry.startPage+2}))})});
    expect(saved.status).toBe(200);const outline=SaveTextbookOutlineResultSchema.parse(await saved.json());expect(outline.entries[1]?.parentId).toBe(outline.entries[0]?.id);
    const harnessScripts = new Map<string, ChapterScript>([[outline.entries[0]!.id, async (scope) => {
      await scopeArticleDefault(scope);
      await submitRequiredScope(scope);
    }]]);
    const contentHarness = harnessInjection(h.repo, harnessScripts);
    const completed = await h.repo.executeTextbookPipeline({ userId: 'owner', documentId: outline.documentId, title: outline.title, tocEntries: outline.entries, lessonJobs: [{ lessonId: outline.entries[0]!.id, text: '当前单元内容' }], poolSize: 1, ...contentHarness.extra });
    expect(completed.ok && completed.value.allLessonsReady).toBe(true);
    expect(contentHarness.driver.asks[0]).toContain('  - 发音');
  },30000);
  it('目录缺失、非法层级、倒退页码不保存；无文件能力返回友好错误',async()=>{
    for(const proposal of [null,{entries},{tocEndPage:2,entries:[{title:'坏目录',level:'unknown',startPage:1}]},{tocEndPage:2,entries:[{title:'第二课',level:'lesson',startPage:2},{title:'第一课',level:'lesson',startPage:1}]}]) {
      const h=harness(proposal);expect((await h.post(4)).status).toBeGreaterThanOrEqual(400);expect(h.closed).toBe(1);expect(existsSync(h.filePath)).toBe(false);
      const list=await h.repo.listDocuments('owner');expect(list.ok && list.value).toEqual([]);
    }
    const unsupported=harness(undefined,false);expect((await unsupported.post(4)).status).toBeGreaterThanOrEqual(400);expect(unsupported.options).toBeUndefined();
  },30000);
  it('实际目录末页必须在提供范围内；越界裁剪不启动模型',async()=>{
    const h=harness({entries,tocEndPage:30});expect((await h.post(4)).status).toBeGreaterThanOrEqual(400);
    const invalid=harness();expect((await invalid.post(4,5,6)).status).toBeGreaterThanOrEqual(400);expect(invalid.options).toBeUndefined();
  },30000);
  it('残缺、倒退、小数或异常巨大页码均拒绝，不默默使用前 30 页',async()=>{
    for(const range of [[1,undefined],[undefined,2],[2,1],[1.5,2],[0,2],[1,Number.MAX_SAFE_INTEGER]] as const) {
      const h=harness(); expect((await h.post(4,...range)).status).toBe(400); expect(h.options).toBeUndefined();
    }
  });
});

describe('智能导入核对 PDF 原文', () => {
  const lessons = [
    { level: 'lesson', title: 'Lesson One', startPage: 1, endPage: 2 },
    { level: 'lesson', title: 'Lesson Two', startPage: 3 },
  ];
  async function preview(lines: string[], proposal = lessons, offset?: number) {
    const h = harness({ entries: proposal, tocEndPage: 1, pageOffset: offset });
    const pdf = await PDFDocument.create();
    for (const line of lines) pdf.addPage().drawText(line, { x: 30, y: 700, size: 16 });
    const filePath = join(testRuntimeDir(), 'smart-' + crypto.randomUUID() + '.pdf');
    sources.push(filePath);
    await writeFile(filePath, await pdf.save());
    const post = (route: string, body: object) => h.app.request('/api/documents/owner/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath, ...body }),
    });
    const res = await post('extract-toc-llm?smart=1', {});
    expect(res.status).toBe(200);
    return { h, post, filePath, draft: await res.json() };
  }
  const pages = ['Contents\nLesson One .... 1\nLesson Two .... 3', 'Lesson One\nHello', 'Practice', 'Lesson Two\nWelcome'];
  it('checks every chapter heading and binds the mapped physical ranges to the PDF', async () => {
    const { draft, post, filePath, h } = await preview(pages);
    expect(draft.smart?.kind).toBe('ready');
    expect(draft.smart.entries).toMatchObject([{ startPage: 2, endPage: 3 }, { startPage: 4, endPage: 4 }]);
    const job = { title: 'Test', smartToken: draft.smart.token, tocEntries: draft.smart.entries };
    for (const change of [{ forceOverwrite: true }, { documentId: 'other' }, { tocEntries: draft.entries }]) {
      expect((await post('textbook-pipeline-jobs', { ...job, ...change })).status).toBe(400);
    }
    await writeFile(filePath, await fixturePdf(4));
    expect((await post('textbook-pipeline-jobs', job)).status).toBe(400);
    expect(await h.repo.listDocuments('owner')).toEqual(ok([]));
  }, 30000);
  it('runs the verified ranges through the background job once and protects the saved book', async () => {
    const { draft, post, h } = await preview(pages);
    const job = { title: 'Test', smartToken: draft.smart.token, tocEntries: draft.smart.entries, poolSize: 1 };
    try {
      const response = await post('textbook-pipeline-jobs', job);
      expect(response.status).toBe(202);
      const { jobId, documentId } = await response.json();
      const deadline = Date.now() + 5000;
      while (h.pipelineJobs.get(jobId)?.status === 'running' && Date.now() < deadline) await Bun.sleep(10);
      expect(h.pipelineJobs.get(jobId)).toMatchObject({ status: 'done', successfulLessons: 2 });
      expect(h.seen).toEqual([[2, 3], [4]]);
      expect((await post('textbook-pipeline-jobs', job)).status).toBe(400);
      expect((await post('extract-toc-llm?smart=1', {})).status).toBe(400);
      expect(h.closed).toBe(1);
      const stats = await h.repo.getTextbookAssetStats(documentId, 'owner');
      expect(stats.ok && stats.value.readyLessons).toBe(2);
      expect(h.seen).toHaveLength(2);
    } finally {
      await h.pipelineJobs.shutdown();
    }
  }, 30000);
  it('keeps suspect directories as drafts without writing any learning assets', async () => {
    for (const result of [
      await preview(pages, lessons, 2),
      await preview([...pages.slice(0, 3), 'Different title']),
      await preview(['Contents\nLesson One .... 1\nMissing .... 2\nLesson Two .... 3', ...pages.slice(1)]),
      await preview(pages, [{ ...lessons[0]!, endPage: 3 }, lessons[1]!]),
      await preview(pages, [lessons[0]!, { ...lessons[1]!, startPage: 1 }]),
    ]) {
      expect(result.draft.smart?.kind).toBe('review');
      expect(result.draft.smart.reason.length).toBeGreaterThan(0);
      expect(result.draft.entries).toHaveLength(2);
      expect(await result.h.repo.listDocuments('owner')).toEqual(ok([]));
    }
  }, 30000);
});

it('目录识别遵守明确的首响应期限，拒绝无效设置并清理任务文件', async () => {
  const h = harness(undefined, true, 90);
  expect((await h.post(3,1,3,{firstResponseTimeoutMs:0})).status).toBe(400);
  expect(h.input).toBeUndefined();
  const timed = await h.post(3,1,3,{firstResponseTimeoutMs:10});
  expect((await timed.json()).error?.code).toBe('E_AGENT_FIRST_RESPONSE_TIMEOUT');
  expect(h.closed).toBe(1);
  expect(existsSync(h.filePath)).toBe(false);
  const wall = await h.post(3,1,3,{firstResponseTimeoutMs:500,wallTimeoutMs:15});
  expect((await wall.json()).error?.code).toBe('E_AGENT_WALL_TIMEOUT');
  expect(h.closed).toBe(2);
  expect((await h.post(3,1,3,{firstResponseTimeoutMs:500})).status).toBe(200);
}, 10000);
