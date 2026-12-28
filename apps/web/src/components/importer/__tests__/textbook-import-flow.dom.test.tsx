import { afterEach, describe, expect, it } from 'bun:test';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { canonicalizeTocEntries, planTextbookTasks, type SaveTextbookOutlineRequest, type TocEntry } from '@lexdistill/document-model';
import type { TextbookInspectionResult, TextbookInspectionDocSummary } from '@lexdistill/protocol';
import { useTextbookImportFlow } from '../useTextbookImportFlow.js';
import { TextbookImportInspection } from '../TextbookImportInspection.js';
import { TextbookPageMapping } from '../TextbookPageMapping.js';
import { usePipelineJobStore } from '../../../stores/usePipelineJobStore.js';
import { usePreferencesStore } from '../../../stores/usePreferencesStore.js';
import { __resetPlatformForTest } from '../../../platform/capabilities.js';
import { act, setupDom, type DomHandle } from '../../toc/__tests__/dom-setup.js';

let dom: DomHandle | null = null;
let TocRecognitionPanel: typeof import('../../toc/TocRecognitionPanel.js').TocRecognitionPanel;
let TextbookPipelineImporterTab: typeof import('../TextbookPipelineImporterTab.js').TextbookPipelineImporterTab;
let client: QueryClient | null = null;
const originalFetch = globalThis.fetch;
const previousPreferences = usePreferencesStore.getState();
const selectedPath = 'D:\\教材\\测试教材.pdf';
let currentFlow: ReturnType<typeof useTextbookImportFlow> | undefined;
let ready = false;
let failSlots = false;
let fullReads = 0;
let progressReads = 0;
let fileReplaced = false;
let pendingRequests: import('@lexdistill/document-model').PendingChapter[] = [];
let customDirectory: TocEntry[] | undefined;

function localSlots() {
  if (failSlots) throw new Error('目录暂时无法读取');
  if (customDirectory) return customDirectory.map((entry, index) => ({
    documentId: 'stored-book', lessonId: entry.id, lessonNumber: index + 1, sortOrder: index + 1,
    title: entry.title, kind: entry.level, parentId: entry.parentId ?? null, startPage: entry.startPage,
    endPage: null, status: 'pending', hasPassage: false, hasPreview: false, hasSummary: false,
  }));
  if (savedOutline) {
    const tasks = planTextbookTasks(savedOutline.tocEntries);
    if (!tasks.ok) throw tasks.error;
    return tasks.value.map(({ root: entry, entries, ancestors }, index) => ({
      documentId: 'stored-book', lessonId: entry.id, lessonNumber: index + 1, title: entry.title,
      sortOrder: index + 1, tocEntries: [...ancestors, ...entries],
      kind: entry.level === 'lesson' ? 'lesson' : 'section', parentId: null,
      startPage: entry.startPage, endPage: entry.endPage ?? null,
      status: 'pending', hasPassage: false, hasPreview: false, hasSummary: false,
    }));
  }
  return storedDocument().lessonDetails.map((lesson, index) => ({
    documentId: 'stored-book', lessonId: lesson.lessonId, lessonNumber: index + 1, title: lesson.title, sortOrder: index + 1,
    kind: 'lesson', parentId: null, startPage: index === 0 ? 8 : 10, endPage: null, status: lesson.status,
    hasPassage: lesson.hasPassage, hasPreview: lesson.hasPreview, hasSummary: lesson.hasSummary,
  }));
}
let picked = 0;
let opened = '';
let submitted: Record<string, unknown> | undefined;
let savedOutline: SaveTextbookOutlineRequest | undefined;
let failSave = false;
let lastInspection = '';
let corrupt = '';
let mapCalls = 0;
let llmCalls = 0;

function storedDocument(): TextbookInspectionDocSummary {
  return { documentId: 'stored-book', title: '测试教材', displayTitle: '测试教材', sourceKind: 'user_import',
    lessonCount: 2, readyLessonCount: ready ? 2 : 1, lineCount: ready ? 2 : 1, passageLessonCount: ready ? 2 : 1,
    vocabCount: 7, grammarCount: 2, exerciseCount: 3, updatedAt: '2026-09-30T00:00:00Z', hasShreddedAssets: true,
    matchKind: 'file', outlineConfirmed: true,
    lessonDetails: [
      { lessonId: 'old-l1', title: '第1课', status: 'ready', hasPassage: true, lineCount: 1, vocabCount: 7, grammarCount: 2, exerciseCount: 3, hasPreview: true, hasSummary: true },
      { lessonId: 'old-l2', title: '第2课', status: ready ? 'ready' : 'pending', hasPassage: ready, lineCount: ready ? 1 : 0, vocabCount: 0, grammarCount: 0, exerciseCount: 0, hasPreview: false, hasSummary: false },
    ] };
}
function Harness({ recognize = false, initialPath = '' }: { recognize?: boolean; initialPath?: string }) {
  const [pdfPath, setPdfPath] = React.useState(initialPath);
  const [parseError, setParseError] = React.useState<string | null>(null);
  const flow = useTextbookImportFlow({ pdfPath, setPdfPath, pdfFile: null, setPdfFile: () => {}, docPath: '', setDocPath: () => {}, docUrl: '', setDocUrl: () => {}, setParseError, setDocNote: () => {} });
  currentFlow = flow;
  return <>
    <button onClick={() => { void flow.browse(); }}>选择本地文件</button>
    <button onClick={() => setPdfPath('D:\\教材\\另一份.pdf')}>换教材</button>
    <button onClick={() => flow.setEntries([
      { key: flow.slots.data![0]!.lessonId, title: '第1课', printedPage: '1', kind: 'lesson', level: 1, confidence: 'high' },
      { key: flow.slots.data![1]!.lessonId, title: '第2课', printedPage: '3', kind: 'lesson', level: 1, confidence: 'high' },
    ])}>采用已确认目录</button>
    <button onClick={flow.start}>启动提取</button>
    <button onClick={flow.reuseOutline}>复用目录</button>
    {parseError && <p role="alert">{parseError}</p>}
    {flow.slots.error && <p role="alert">{flow.slots.error.message}</p>}
    <TextbookImportInspection result={flow.inspection.data} document={flow.displayDocument} pending={flow.inspection.isFetching} error={flow.inspection.error}
      onRecheck={() => { void flow.recheck(); }} onContinue={() => flow.setStep(2)} onUse={(id) => { opened = id; }} />
    {recognize && flow.path && flow.inspection.data && !flow.inspection.isFetching && (!flow.targetDocument || flow.rescanOutline) && <TocRecognitionPanel key={flow.sourceKey} file={null} filePath={flow.path}
      onTocConfirmed={flow.confirmOutline} confirmPending={flow.outlineMutation.isPending} onTocInvalidated={() => flow.setEntries(null)} />}
    {flow.entries && <TextbookPageMapping entries={flow.entries} onChange={flow.setEntries} />}
  </>;
}
function DesktopImporterHarness() {
  const [pdfPath, setPdfPath] = React.useState(selectedPath);
  return <TextbookPipelineImporterTab pdfPath={pdfPath} setPdfPath={setPdfPath}
    pdfFile={null} setPdfFile={() => {}} docPath="" setDocPath={() => {}} docUrl="" setDocUrl={() => {}}
    setParseError={() => {}} setDocNote={() => {}} pdfNote={null} setPdfNote={() => {}}
    pdfFileError={null} setPdfFileError={() => {}} docNote={null}
    onClose={() => {}} />;
}
async function tickUntil(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  throw new Error(`界面未在预期时间更新：${JSON.stringify({ path: currentFlow?.path, inspection: currentFlow?.inspection.status, slots: currentFlow?.slots.status, fetching: currentFlow?.slots.isFetching, error: currentFlow?.slots.error?.message })}`);
}
async function click(text: string) {
  await tickUntil(() => [...document.querySelectorAll('button')].some(button => button.textContent?.includes(text)));
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!button) throw new Error(`缺少按钮：${text}`);
  await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
}
async function prepare(tocEndPage?: number, recognizedEntries?: TocEntry[], smartResponse?: (signal?: AbortSignal | null) => Promise<unknown>) {
  dom = await setupDom(true);
  // Base UI 的 DOM 能力检测必须发生在 jsdom 环境就绪之后。
  ({ TocRecognitionPanel } = await import('../../toc/TocRecognitionPanel.js'));
  ({ TextbookPipelineImporterTab } = await import('../TextbookPipelineImporterTab.js'));
  customDirectory = undefined;
  fullReads = 0; progressReads = 0;
  pendingRequests = [];
  ready = false; failSlots = false; fileReplaced = false; picked = 0; opened = ''; submitted = undefined;
  corrupt = ''; lastInspection = '';
  savedOutline = undefined; failSave = false; mapCalls = 0; llmCalls = 0;
  __resetPlatformForTest();
  Object.assign(window, { __TAURI__: { core: { invoke: async (command: string, args: unknown) => {
    if (command === 'local_import_epub_file') {
      const { requestId } = args as { requestId: string };
      expect(args).toEqual({ requestId });
      return { userId: 'student_web_01', data: {
        requestId, title: 'Stories', lessons: 2, language: 'ja', filename: 'Stories.epub',
        documentId: 'doc_epub_' + 'a'.repeat(64), taskId: 'import_epub_' + requestId,
      } };
    }
    if (command === 'local_cancel_textbook_inspection') return;
    if (command === 'local_inspect_textbook') {
      const { filePath, requestId } = args as { filePath: string; requestId: string };
      expect(requestId).toBeString();
      lastInspection = requestId;
      const doc = storedDocument();
      if (savedOutline) {
        doc.hasShreddedAssets = false; doc.readyLessonCount = 0; doc.passageLessonCount = 0;
        doc.lineCount = 0; doc.vocabCount = 0; doc.grammarCount = 0; doc.exerciseCount = 0;
        doc.lessonDetails = savedOutline.tocEntries.map(entry => ({ lessonId: entry.id, title: entry.title, status: 'pending',
          hasPassage: false, lineCount: 0, vocabCount: 0, grammarCount: 0, exerciseCount: 0, hasPreview: false, hasSummary: false }));
        doc.lessonCount = doc.lessonDetails.length;
      }
      const data: TextbookInspectionResult = !fileReplaced && filePath === selectedPath && (tocEndPage === undefined || savedOutline)
        ? { status: ready && !savedOutline ? 'ready' : 'partial', canDirectlyUse: doc.hasShreddedAssets,
            summary: `已导入：${doc.readyLessonCount}/${doc.lessonCount} 课就绪`, matchedDocument: doc }
        : { status: 'not_imported', canDirectlyUse: false, summary: '尚未导入' };
      return { userId: 'student_web_01', requestId, data };
    }
    if (command === 'local_save_textbook_outline') {
      const { request, requestId, inspectionId } = args as { request: SaveTextbookOutlineRequest; requestId: string; inspectionId: string };
      expect(inspectionId).toBe(lastInspection);
      expect(request.filePath).toBe(selectedPath);
      expect(requestId).toBeString();
      if (failSave) throw new Error('目录保存失败，请重试');
      const canonical = canonicalizeTocEntries(request.tocEntries);
      const tasks = planTextbookTasks(canonical);
      if (!tasks.ok) throw tasks.error;
      const roots = tasks.value.map(task => task.root);
      const lessons = roots.filter(e => e.level === 'lesson' || e.level === 'session');
      const entries: TocEntry[] = canonical.map(e => ({ ...e }));
      if (corrupt === 'page') entries[0]!.startPage++;
      if (corrupt === 'parent') entries[1]!.parentId = 'missing';
      if (corrupt === 'duplicate') entries[1]!.id = entries[0]!.id;
      if (!corrupt) savedOutline = request;
      return {
        userId: corrupt === 'owner' ? 'wrong' : 'student_web_01', inspectionId: corrupt === 'inspection' ? 'stale' : inspectionId,
        requestId: corrupt === 'request' ? 'stale' : requestId, warning: null,
        data: { documentId: corrupt === 'document' ? 'wrong' : 'stored-book', title: request.title,
          lessonCount: lessons.length || roots.length, totalEntries: corrupt === 'total' ? 50 : roots.length,
          minPage: Math.min(...roots.map(e => e.startPage)), maxPage: Math.max(...roots.map(e => e.endPage ?? e.startPage)), entries },
      };
    }
    if (command === 'local_textbooks') {
      if ((args as {request: {kind:string}}).request.kind === 'pending') {
        expect(args).toEqual({ request: { kind: 'pending', documentId: 'stored-book' } });
        return { userId:'student_web_01', data:{documentId:'stored-book',requests:pendingRequests} };
      }
      if ((args as {request: {kind:string}}).request.kind === 'importProgress') {
        progressReads++;
        expect(args).toEqual({ request: { kind: 'importProgress', documentId: 'stored-book' } });
        const first = { lessonId:'one',title:'节选任务',startPage:3,endPage:5,status:'ready' };
        const tasks = corrupt === 'duplicate' ? [first,first] : [first];
        return { userId:'student_web_01', data:{documentId:corrupt==='document'?'wrong':'stored-book', tasks} };
      }
      fullReads++;
      expect(args).toEqual({ request: { kind: 'slots', documentId: 'stored-book' } });
      return { userId: 'student_web_01', data: { documentId: 'stored-book', slots: localSlots() } };
    }
    expect(command).toBe('platform_pick_file'); picked++; return selectedPath;
  } } } });
  usePipelineJobStore.getState().clearActiveJob();
  const merge = usePreferencesStore.persist.getOptions().merge!;
  usePreferencesStore.setState(merge({
    agentRuntimeId: 'codex-acp', pipelineRuntimeId: '', runtimeModels: {}, runtimeEfforts: {},
    pipelineModel: 'user-selected-model', pipelineEffort: 'low', pipelinePoolSize: '2',
  }, usePreferencesStore.getState()));
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/map-pdf') && tocEndPage !== undefined) { mapCalls++; return Response.json({
      detectedTocRange: { startPage: tocEndPage - 2, endPage: tocEndPage, reason: '测试目录探测' },
    }); }
    if (url.includes('/extract-toc-llm')) {
      const { firstResponseTimeoutMs, stallTimeoutMs, wallTimeoutMs } = usePreferencesStore.getState().pipelineSettings;
      expect(JSON.parse(String(init?.body)).timeouts).toEqual({ firstResponseTimeoutMs, stallTimeoutMs, wallTimeoutMs });
    }
    if (url.endsWith('/extract-toc-llm?smart=1') && smartResponse) {
      llmCalls++;
      return Response.json({ tocEndPage, entries: recognizedEntries, smart: await smartResponse(init?.signal) });
    }
    if (url.endsWith('/extract-toc-llm') && tocEndPage !== undefined) {
      llmCalls++;
      const body = JSON.parse(String(init?.body)) as { endPage: number };
      expect(body.endPage).toBeUndefined(); expect('startPage' in body).toBe(false);
      return Response.json({ tocEndPage, entries: recognizedEntries ?? [
        { id: 'recognized-1', title: '第1课', level: 'lesson', startPage: 2 },
        { id: 'recognized-2', title: '第2课', level: 'lesson', startPage: 9 },
      ] });
    }
    if (url.endsWith('/inspect-import')) throw new Error('桌面教材预检不应调用 HTTP');
    if (url.endsWith('/textbook-pending/stored-book/active')) return Response.json({ active: false });
    if (url.endsWith('/textbook-outline')) throw new Error('桌面目录保存不应发出 HTTP 请求');
    if (url.endsWith('/textbook-pipeline-jobs')) {
      submitted = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ jobId: 'test-job', documentId: 'stored-book', userId: 'student_web_01', title: '测试教材', status: 'running', totalLessons: 2, doneLessons: 0, successfulLessons: 0, failedLessons: [], startedAt: '2026-09-30T00:00:00Z' }, { status: 202 });
    }
    throw new Error(`未预期的请求：${url}`);
  }, { preconnect: originalFetch.preconnect });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const root = dom.root;
  act(() => root.render(<QueryClientProvider client={client!}><Harness recognize={tocEndPage !== undefined} /></QueryClientProvider>));
}
afterEach(() => {
  dom?.teardown(); dom = null;
  client?.clear(); client = null;
  globalThis.fetch = originalFetch;
  currentFlow = undefined;
  usePipelineJobStore.getState().clearActiveJob();
  usePreferencesStore.setState(previousPreferences);
  __resetPlatformForTest();
});

// Base UI caches a no-op layout effect when SSR tests load it before jsdom exists.
async function isolatedDialogTest(pattern: string) {
  if (process.env['LEXDISTILL_DIALOG_CASE'] === pattern) return false;
  const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path, '--test-name-pattern', pattern], {
    env: { ...process.env, LEXDISTILL_DIALOG_CASE: pattern }, stdout: 'ignore', stderr: 'pipe',
  });
  const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ exit, output: exit ? output : '' }).toEqual({ exit: 0, output: '' });
  return true;
}

describe('Tauri 教材导入交互集成：真实 Hook、Query 与检测/页码组件', () => {
  it('导入订阅只在章节落库时刷新，忽略其他任务和其他档案的推送', async () => {
    await prepare();
    const { usePipelineJobSubscription } = await import('../../../queries/pipeline-jobs.js');
    const { useTextbookProgressQuery } = await import('../../../queries/textbook-slots.js');
    const job = {
      jobId: 'test-job', documentId: 'stored-book', userId: 'student_web_01', title: '测试教材',
      status: 'running' as const, totalLessons: 2, doneLessons: 0, successfulLessons: 0,
      failedLessons: [], startedAt: '2026-09-30T00:00:00Z', currentStage: 'preparing' as const,
    };
    function Subscription() {
      usePipelineJobSubscription(job.userId);
      useTextbookProgressQuery(job.documentId, job.userId, job.jobId);
      return null;
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
    let closed = false;
    const events = new Map<string, (value: { data: string }) => void>();
    class Stream {
      addEventListener(event: string, receive: (value: { data: string }) => void) { events.set(event, receive); }
      close() { closed = true; }
    }
    const send = async (changes: object) => {
      await act(async () => {
        events.get('pipeline.progress')!({ data: JSON.stringify({ ...job, ...changes }) });
        await new Promise(resolve => setTimeout(resolve, 5));
      });
    };
    Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: Stream });
    globalThis.fetch = Object.assign(async () => Response.json(job), { preconnect: originalFetch.preconnect });
    try {
      await act(async () => {
        usePipelineJobStore.getState().setActiveJob(job);
        dom!.root.render(<QueryClientProvider client={client!}><Subscription /></QueryClientProvider>);
      });
      await tickUntil(() => events.has('pipeline.progress') && progressReads > 0);
      const before = progressReads;
      await send({ currentStage: 'extracting' });
      expect(usePipelineJobStore.getState().activeJob?.currentStage).toBe('extracting');
      expect(progressReads).toBe(before);
      for (const bad of [{ userId: 'other' }, { jobId: 'different' }, { documentId: 'foreign' }, { doneLessons: '1' },
        { totalLessons: 3 }, { successfulLessons: 1 }, { doneLessons: 3 },
        { status: 'done', doneLessons: 1, successfulLessons: 1 }, { status: 'idle' }]) {
        await send(bad);
        expect(usePipelineJobStore.getState().activeJob?.currentStage).toBe('extracting');
      }
      await send({ currentStage: 'saved', doneLessons: 1, successfulLessons: 1 });
      await tickUntil(() => progressReads === before + 1);
      await send({ currentStage: 'queued', doneLessons: 1, successfulLessons: 1 });
      expect(progressReads).toBe(before + 1);
      await send({ currentStage: 'extracting', doneLessons: 1, successfulLessons: 0 });
      expect(usePipelineJobStore.getState().activeJob?.successfulLessons).toBe(1);
      await send({ status: 'cancelled', doneLessons: 1, successfulLessons: 1, finishedAt: '2026-09-30T00:01:00Z' });
      expect(closed).toBe(true);
      await send({ currentStage: 'saving' });
      expect(usePipelineJobStore.getState().activeJob?.status).toBe('cancelled');
    } finally {
      if (previous) Object.defineProperty(globalThis, 'EventSource', previous);
      else Reflect.deleteProperty(globalThis, 'EventSource');
    }
  });

  it('进度页仅读取当前教材的任务摘要，拒绝错书和重复课次并可重试', async () => {
    await prepare();
    const { TextbookPipelineProgress } = await import('../TextbookPipelineProgress.js');
    const job = { jobId:'test-job',documentId:'stored-book',userId:'student_web_01',title:'测试教材',
      status:'running' as const,totalLessons:1,doneLessons:1,successfulLessons:1,failedLessons:[],startedAt:'2026-09-30T00:00:00Z' };
    corrupt = 'document';
    await act(async () => {
      usePipelineJobStore.getState().setActiveJob(job);
      dom!.root.render(<QueryClientProvider client={client!}><Harness />
        <TextbookPipelineProgress job={job} onClose={()=>{}} onRecheck={()=>{}} onReset={()=>{}} />
      </QueryClientProvider>);
    });
    await click('章节总表');
    await tickUntil(() => !!document.body.textContent?.includes('重新读取章节'));
    expect(document.body.textContent).not.toContain('节选任务');
    corrupt = 'duplicate';
    await click('重新读取章节');
    await tickUntil(() => progressReads === 2 && !!document.body.textContent?.includes('重新读取章节'));
    expect(document.body.textContent).not.toContain('节选任务');
    corrupt = '';
    await click('重新读取章节');
    await tickUntil(() => !!document.body.textContent?.includes('节选任务'));
    expect(document.body.textContent).toContain('P3–P5');
    expect(fullReads).toBe(0);
  });

  it('教材导入弹窗直接呈现文件流水线步骤（不含已退役 JSON 标签页）', async () => {
    if (await isolatedDialogTest('教材导入弹窗直接呈现文件流水线步骤')) return;
    await prepare();
    const { TextbookImporterModal } = await import('../../TextbookImporterModal.js');
    let closed = 0;
    act(() => dom!.root.render(<QueryClientProvider client={client!}><TextbookImporterModal isOpen onClose={() => { closed++; }} /></QueryClientProvider>));
    await tickUntil(() => Boolean(document.querySelector('[role="dialog"]')));
    expect(document.querySelector('input[aria-label="本地 PDF 路径"]')).toBeNull();
    expect(document.body.textContent).not.toContain('JSON 内容');
    expect([...document.querySelectorAll('button')].find(button => button.textContent?.includes('确认导入并激活'))).toBeUndefined();
    expect(document.body.textContent).toContain('选择并导入文本文件');
    expect(document.body.textContent).toContain('选择并导入 EPUB');
    expect(document.body.textContent).toContain('选择并导入 MOBI');
    await click('选择并导入 EPUB');
    await tickUntil(() => Boolean(document.body.textContent?.includes('已导入《Stories》，共 2 课')));
    expect(picked).toBe(0);
    await click('粘贴课文');
    expect(document.querySelector('textarea[aria-label="课文正文"]')).not.toBeNull();
    await click('使用文件路径或网址');
    expect(document.querySelector('input[aria-label="本地 PDF 路径"]')).not.toBeNull();
    await click('Close');
    expect(closed).toBe(1);
  });
  it('目录缩进取父子关系，层级编辑同步保存父节点；重新读取仍保留全部子标题', async () => {
    if (await isolatedDialogTest('目录缩进')) return;
    await prepare(12, [
      { id: 'intro', title: '准备部分', level: 'unit', startPage: 1 },
      { id: 'nested-lesson', title: '嵌套课次', level: 'lesson', parentId: 'intro', startPage: 1 },
      { id: 'deep', title: '发音细节', level: 'section', parentId: 'nested-lesson', startPage: 2 },
      { id: 'main', title: '正式第一课', level: 'lesson', startPage: 4 },
    ]);
    await click('选择本地文件');
    await click('目录识别设置');
    expect((document.querySelector('input[aria-label="目录结束页"]') as HTMLInputElement).value).toBe('');
    await click('识别目录');
    await tickUntil(() => Boolean(document.querySelector('[aria-label="目录层级列表"]')));
    expect(document.querySelector('[aria-label="目录标题 1"]')).toBeNull();
    await click('编辑目录');
    await tickUntil(() => Boolean(document.querySelector('[aria-label="目录类型 4"]')));
    expect(document.querySelector('[aria-label="目录类型 1"]')?.textContent).toContain('单元');
    expect(document.querySelector('[aria-label="目录类型 2"]')?.textContent).toContain('课');
    expect(document.querySelector('[aria-label="目录类型 3"]')?.textContent).toContain('小节');
    // 将原课内小节改为单元，实际 parentId 必须一并移除。
    await act(async () => {
      const trigger = document.querySelector('[aria-label="目录类型 3"]') as HTMLButtonElement;
      trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await tickUntil(() => Boolean([...document.querySelectorAll('[role="option"]')].find(option => option.textContent?.includes('单元'))));
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes('单元'))!;
    await act(async () => option.focus());
    await act(async () => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await tickUntil(() => document.querySelector('[aria-label="目录类型 3"]')?.textContent?.includes('单元') === true);
    await click('确认目录草稿');
    await tickUntil(() => currentFlow?.step === 3);
    expect(savedOutline?.tocEntries.map(entry => [entry.id, entry.parentId])).toEqual([
      ['intro', undefined], ['nested-lesson', 'intro'], ['deep', undefined], ['main', undefined],
    ]);
    await tickUntil(() => currentFlow?.slots.data?.length === 3);
    await click('复用目录');
    expect(currentFlow?.entries?.map(entry => [entry.key, entry.level, entry.parentId])).toEqual([
      ['intro', 1, undefined], ['nested-lesson', 2, 'intro'], ['deep', 1, undefined], ['main', 1, undefined],
    ]);
    await click('启动提取');
    await tickUntil(() => Boolean(submitted));
    expect(submitted?.tocEntries).toMatchObject(savedOutline!.tocEntries);
    expect([mapCalls, llmCalls]).toEqual([0, 1]);
  });
  for (const tocEndPage of [21, 12]) {
    it(`目录结束于 PDF 第 ${tocEndPage} 页：确认目录即默认换算并启动，允许修改默认页码`, async () => {
      await prepare(tocEndPage);
      await click('选择本地文件');
      await click('目录识别设置');
      expect((document.querySelector('input[aria-label="目录结束页"]') as HTMLInputElement).value).toBe('');
      await click('识别目录');
      await tickUntil(() => [...document.querySelectorAll('button')].some(button => button.textContent?.includes('确认目录草稿') && !button.disabled));
      await click('确认目录草稿');
      await tickUntil(() => currentFlow?.step === 3);
      expect(currentFlow?.entries?.map(entry => entry.physicalPage)).toEqual([2 + tocEndPage, 9 + tocEndPage]);
      expect(savedOutline?.tocEntries.map(entry => entry.startPage)).toEqual([2 + tocEndPage, 9 + tocEndPage]);
      expect(submitted).toBeUndefined();
      const input = document.querySelector('input[aria-label="第一条目录对应的 PDF 页"]');
      if (!(input instanceof HTMLInputElement)) throw new Error('页码输入缺失');
      expect(input.value).toBe(String(2 + tocEndPage));
      await click('启动提取');
      await tickUntil(() => Boolean(submitted));
      const entries = submitted?.tocEntries as Array<{ startPage: number }>;
      expect(submitted?.documentId).toBe('stored-book');
      expect(entries.map(entry => entry.startPage)).toEqual([2 + tocEndPage, 9 + tocEndPage]);
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, String(3 + tocEndPage));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click('确认页码对应并换算');
      expect(currentFlow?.entries?.map(entry => entry.physicalPage)).toEqual([3 + tocEndPage, 10 + tocEndPage]);
    });
  }
  it('保存失败保留草稿可重试；保存成功重进后自动读回目录，不重新探测或调用模型', async () => {
    await prepare(12);
    await click('选择本地文件');
    await click('目录识别设置');
    expect((document.querySelector('input[aria-label="目录结束页"]') as HTMLInputElement).value).toBe('');
    await click('识别目录');
    await tickUntil(() => [...document.querySelectorAll('button')].some(button => button.textContent?.includes('确认目录草稿') && !button.disabled));
    failSave = true; await click('确认目录草稿');
    await tickUntil(() => document.body.textContent?.includes('目录保存失败') === true);
    expect(currentFlow?.entries).toBeNull(); expect(currentFlow?.step).not.toBe(3);
    expect(savedOutline).toBeUndefined(); expect(submitted).toBeUndefined();
    failSave = false; await click('确认目录草稿');
    await tickUntil(() => currentFlow?.step === 3);
    const calls = [mapCalls, llmCalls];
    act(() => dom!.root.render(<QueryClientProvider client={client!}><DesktopImporterHarness /></QueryClientProvider>));
    await tickUntil(() => document.body.textContent?.includes('目录已保存，正文尚未提取') === true);
    await click('2. 核对目录');
    await tickUntil(() => Boolean(document.querySelector('section[aria-label="已保存目录"] tbody tr')));
    expect([...document.querySelectorAll<HTMLTableRowElement>('section[aria-label="已保存目录"] tbody tr')].map(row => row.cells[1]?.textContent)).toEqual(['14', '21']);
    expect(document.querySelector('input[aria-label="目录结束页"]')).toBeNull();
    expect([mapCalls, llmCalls]).toEqual(calls);
    expect(submitted).toBeUndefined();
    await click('继续整理内容');
    expect(document.querySelector('input[aria-label="第1课 PDF 起始页"]')).toBeNull();
    expect(document.querySelector('input[aria-label="教材提取并发数量"]')).toBeNull();
    expect(document.body.textContent).toContain('user-selected-model · low · 2 个 Worker');
    expect(document.querySelector('input[aria-label="首响应超时（毫秒）"]')).toBeNull();
    await click('调整正文页码');
    expect((document.querySelector('input[aria-label="第1课 PDF 起始页"]') as HTMLInputElement | null)?.value).toBe('14');
    await click('调整正文页码');
    await click('模型与并发');
    const concurrency = document.querySelector<HTMLInputElement>('input[aria-label="教材提取并发数量"]')!;
    expect(concurrency.value).toBe('2');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(concurrency, '5');
      concurrency.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('模型与并发');
    expect(document.body.textContent).toContain('5 个 Worker');
    const budgets = usePreferencesStore.getState().pipelineSettings;
    await click('开始整理教材');
    await tickUntil(() => Boolean(submitted));
    expect(submitted?.runtimeId).toBe('codex-native');
    expect(submitted?.model).toBe('user-selected-model');
    expect(submitted?.effort).toBe('low');
    expect(submitted?.poolSize).toBe(5);
    expect(submitted).toMatchObject({ firstResponseTimeoutMs: budgets.firstResponseTimeoutMs, stallTimeoutMs: budgets.stallTimeoutMs });
  });
  it('原生路径选择后展示实际逐课内容，打开已有教材，重新检测更新完成状态', async () => {
    await prepare();
    await click('选择本地文件');
    await tickUntil(() => currentFlow?.inspection.data?.status === 'partial');
    expect(picked).toBe(1);
    expect(currentFlow?.path).toBe(selectedPath);
    expect(document.body.textContent).toContain('1/2 个部分就绪');
    expect(document.querySelector('tbody')).toBeNull();
    await click('按目录核对已保存内容');
    const rows = [...document.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('第1课已就绪已保存723');
    expect(rows[1]?.textContent).toContain('第2课待提取未保存000');
    await click('打开已导入内容');
    expect(opened).toBe('stored-book');
    ready = true;
    await click('重新检测');
    await tickUntil(() => currentFlow?.inspection.data?.status === 'ready');
    expect(document.body.textContent).toContain('2/2 个部分就绪');
    expect(document.querySelectorAll('tbody tr')[1]?.textContent).toContain('已就绪已保存');
  });

  it('拒绝过期的目录回执和被改写的章节，不启动正文提取', async () => {
    await prepare();
    await click('选择本地文件');
    await tickUntil(() => currentFlow?.entries?.length === 2);
    for (corrupt of ['owner', 'inspection', 'request', 'document', 'page', 'parent', 'duplicate', 'total']) {
      await act(async () => {
        await expect(currentFlow!.confirmOutline(currentFlow!.entries!)).rejects.toThrow('目录保存回执');
      });
      expect(currentFlow?.step).not.toBe(3);
      expect(submitted).toBeUndefined();
    }
    expect(savedOutline).toBeUndefined();
    expect([mapCalls, llmCalls]).toEqual([0, 0]);
  });

  it('同一路径换成未导入的 PDF 后不复用原书目录或覆盖设置', async () => {
    await prepare();
    await click('选择本地文件');
    await tickUntil(() => currentFlow?.entries?.length === 2);
    await act(async () => currentFlow?.setForceOverwrite(true));
    fileReplaced = true;
    await click('重新检测');
    await tickUntil(() => currentFlow?.inspection.data?.status === 'not_imported');
    expect(currentFlow?.targetDocument).toBeUndefined();
    expect(currentFlow?.entries).toBeNull();
    expect(currentFlow?.forceOverwrite).toBe(false);
    await click('启动提取');
    expect(submitted).toBeUndefined();
  });
  it('用户确认印刷页映射后只提交物理页，保留原课 ID，并传递真实用户模型配置', async () => {
    await prepare();
    await click('选择本地文件');
    await tickUntil(() => Boolean(currentFlow?.slots.data?.length));
    await click('采用已确认目录');
    await click('启动提取');
    expect(submitted).toBeUndefined();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('PDF 实际页码');
    const input = document.querySelector('input[aria-label="第一条目录对应的 PDF 页"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('页码输入缺失');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '8');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('确认页码对应并换算');
    expect(currentFlow?.entries?.map((e) => e.physicalPage)).toEqual([8, 10]);
    await act(async () => {
      usePreferencesStore.setState({
        agentRuntimeId: 'opencode', runtimeModels: { opencode: 'user-selected-model' },
        runtimeEfforts: { opencode: 'low' },
      });
    });
    await click('启动提取');
    await tickUntil(() => Boolean(submitted));
    expect(submitted?.filePath).toBe(selectedPath);
    expect(submitted?.documentId).toBe('stored-book');
    expect(submitted?.runtimeId).toBe('opencode');
    expect(submitted?.model).toBe('user-selected-model');
    expect(submitted?.effort).toBe('low');
    expect(submitted?.poolSize).toBe(2);
    expect(submitted?.forceOverwrite).toBe(false);
    expect(submitted?.tocEntries).toEqual([
      { id: 'old-l1', title: '第1课', level: 'lesson', startPage: 8, sortOrder: 1 },
      { id: 'old-l2', title: '第2课', level: 'lesson', startPage: 10, sortOrder: 2 },
    ]);
  });

  it('重用已保存目录保留单元、章、独立部分和父节点，不按上一课猜关联', async () => {
    await prepare();
    customDirectory = [
      { id: 'u', title: '单元', level: 'unit', startPage: 1 },
      { id: 'c', title: '章', level: 'chapter', parentId: 'u', startPage: 1 },
      { id: 'i', title: '导入部分', level: 'section', parentId: 'c', startPage: 1 },
      { id: 'l', title: '课次', level: 'lesson', parentId: 'c', startPage: 4 },
      { id: 's', title: '课内小节', level: 'section', parentId: 'l', startPage: 5 },
    ];
    await click('选择本地文件');
    await tickUntil(() => currentFlow?.slots.data?.length === 5);
    await click('复用目录');
    expect(currentFlow?.entries?.map(entry => entry.directoryLevel)).toEqual(customDirectory.map(entry => entry.level));
    await click('启动提取');
    await tickUntil(() => Boolean(submitted));
    expect(submitted?.tocEntries).toEqual(customDirectory.map((entry, index) => ({ ...entry, sortOrder: index + 1 })));
  });

  it('目录读取失败不能假装空目录；换文件不会绑定另一份教材', async () => {
    await prepare(); failSlots = true;
    await click('选择本地文件');
    await tickUntil(() => Boolean(currentFlow?.inspection.data));
    expect(currentFlow?.displayDocument?.documentId).toBe('stored-book');
    await tickUntil(() => Boolean(currentFlow?.slots.isError));
    expect(currentFlow?.targetDocument?.documentId).toBe('stored-book');
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    expect(document.body.textContent).not.toContain('确认教材版本');
    await click('复用目录');
    expect(currentFlow?.entries).toBeNull();
    await click('换教材');
    await tickUntil(() => currentFlow?.inspection.data?.status === 'not_imported');
    expect(currentFlow?.targetDocument).toBeUndefined();
    expect(document.body.textContent).not.toContain('已导入《测试教材》');
  });
});

it('keeps an uncertain request until confirmed and never restarts extraction automatically', async () => {
  if (await isolatedDialogTest('keeps an uncertain request')) return;
  await prepare();
  pendingRequests = [{ taskId: 'task', attemptId: 'attempt', chapterId: 'a', title: '第一课', updatedAt: '2026-12-16T00:00:00Z' }];
  let disposition: unknown;
  const baseFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/textbook-pending/stored-book/abandon')) {
      disposition = JSON.parse(String(init?.body));
      pendingRequests = [];
      return Response.json({ abandoned: true });
    }
    return baseFetch(input, init);
  }, { preconnect: originalFetch.preconnect });
  act(() => dom!.root.render(<QueryClientProvider client={client!}><DesktopImporterHarness /></QueryClientProvider>));
  await click('核对待确认请求');
  await tickUntil(() => document.querySelector('[role="dialog"]') !== null);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('重复计费');
  await click('保留待确认');
  await tickUntil(() => !document.querySelector('[role="dialog"]'));
  expect(disposition).toBeUndefined();
  await click('核对待确认请求');
  await click('确认放弃本次结果');
  await tickUntil(() => !document.body.textContent?.includes('核对待确认请求'));
  expect(disposition).toEqual({ taskId: 'task', attemptId: 'attempt', chapterId: 'a', acceptDuplicateCost: true });
  expect(submitted).toBeUndefined();
});

describe('智能导入桌面入口', () => {
  const printed: TocEntry[] = [
    { id: 'a', title: 'Lesson One', level: 'lesson', startPage: 1, endPage: 2 },
    { id: 'b', title: 'Lesson Two', level: 'lesson', startPage: 3 },
  ];
  const smart = {
    kind: 'ready', token: 'a'.repeat(64), entries: [
      { ...printed[0], startPage: 2, endPage: 3 }, { ...printed[1], startPage: 4, endPage: 4 },
    ],
  };
  async function open(smartResponse: (signal?: AbortSignal | null) => Promise<unknown>) {
    await prepare(1, printed, smartResponse);
    act(() => dom!.root.render(<QueryClientProvider client={client!}><DesktopImporterHarness /></QueryClientProvider>));
    await tickUntil(() => [...document.querySelectorAll('button')].some(b => !b.disabled && b.textContent?.includes('智能导入')));
    expect(document.body.textContent).toContain('专业导入');
    expect(llmCalls).toBe(0);
    await click('智能导入');
  }
  it('uses verified physical pages once with existing runtime preferences and no separate save', async () => {
    await open(async () => smart);
    await tickUntil(() => Boolean(submitted));
    expect(llmCalls).toBe(1);
    expect(submitted).toMatchObject({ smartToken: smart.token, filePath: selectedPath, forceOverwrite: false,
      runtimeId: 'codex-native', model: 'user-selected-model', effort: 'low', tocEntries: smart.entries });
    expect(submitted?.documentId).toBeUndefined();
    expect(savedOutline).toBeUndefined();
  });
  it('shows the unconfirmed draft and requires review without a second model call', async () => {
    await open(async () => ({ kind: 'review', reason: '正文页需要核对' }));
    await tickUntil(() => document.body.textContent?.includes('正文页需要核对') === true);
    expect(document.body.textContent).toContain('Lesson Two');
    expect(submitted).toBeUndefined();
    expect(savedOutline).toBeUndefined();
    await click('确认目录草稿');
    await tickUntil(() => Boolean(savedOutline));
    expect(savedOutline?.tocEntries[0]).toMatchObject({ startPage: 2, endPage: 3 });
    await tickUntil(() => [...document.querySelectorAll('button')].some(b => b.textContent?.includes('调整正文页码')));
    await click('调整正文页码');
    const first = document.querySelector('input[aria-label="第一条目录对应的 PDF 页"]');
    if (!(first instanceof HTMLInputElement)) throw new Error('缺少手动映射');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(first, '4');
      first.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('确认页码对应并换算');
    await click('保存目录调整');
    await tickUntil(() => savedOutline?.tocEntries[0]?.startPage === 4);
    expect(savedOutline?.tocEntries[0]?.endPage).toBe(5);
    expect(llmCalls).toBe(1);
    expect(submitted).toBeUndefined();
  });
  it('cancels recognition and ignores late model success', async () => {
    const waiting = Promise.withResolvers<unknown>();
    let signal: AbortSignal | null | undefined;
    await open(async current => { signal = current; return waiting.promise; });
    await click('停止识别');
    expect(signal?.aborted).toBe(true);
    await act(async () => { waiting.resolve(smart); await new Promise(resolve => setTimeout(resolve, 15)); });
    expect(submitted).toBeUndefined();
    expect(savedOutline).toBeUndefined();
  });
});
