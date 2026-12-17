import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { truncate } from 'node:fs/promises';
import { readChapterImages } from '../application/pdf-import/chapter-images.js';
import { dirname } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PdfTaskWorkspace, directoryWindow, pdfReadingInstructions } from '../application/pdf-import/pdf-task-workspace.js';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { harnessInjection, stubPoolDriver, type ChapterScript } from './agentpool-pipeline-harness.js';
import type { McpChapterScope } from '../mcp/textbook-mcp-scope.js';
import type { AgentPoolLease } from '@lexdistill/agent-runtime';
import * as schema from '@lexdistill/storage-sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { pinProcessToTestRuntime } from './pdf-test-runtime.js';

pinProcessToTestRuntime();

const repos: DrizzleLearnerRepository[] = [];
const workspaces: PdfTaskWorkspace[] = [];
afterEach(async () => { for (const ws of workspaces.splice(0)) await ws.close(); for (const repo of repos.splice(0)) repo.getRawDb().close(); });
export async function textPdf(count: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i++) pdf.addPage().drawText(`PDF page marker ${i}`, { x: 30, y: 300, font });
  return pdf.save();
}
async function workspace(bytes: Uint8Array) {
  const created = await PdfTaskWorkspace.create(bytes); if (!created.ok) throw created.error;
  workspaces.push(created.value); return created.value;
}
let fileRpcSeq = 0;
async function submitPage(scope: McpChapterScope, page: number, scan = false) {
  const text = `PDF page marker ${page}`;
  const groups = [{ page, kind: 'articles', count: 1, anchors: [text] }];
  if (scan) groups.push({ page: page + 1, kind: 'sentences', count: 1, anchors: ['方言'] });
  const plan = await scope.submission.execute('inventory', { groups }, `inventory-${++fileRpcSeq}`);
  if (!plan.ok) throw plan.error;
  if (scan) await scope.submission.execute('sentences', { items: [{ text: '方言' }] }, 'scan');
  const result = await scope.submission.execute('articles', { items: [{ text }] }, `file-${++fileRpcSeq}`);
  if (!result.ok) throw result.error;
}
describe('裁剪 PDF → 连续 Worker → 内容暂存 → 章节事务', () => {
  it('限定原书按需查阅，区分参考页和待保存页，限制预算并响应取消', async () => {
    const ws = await workspace(await textPdf(3));
    const { ChapterReader } = await import('../tools/chapter-reader.js');
    const reader = new ChapterReader(ws, [{ title: 'Index', startPage: 1, endPage: 3 }], 1, 2);
    const abort = new AbortController();
    const call = (name: 'read_pages' | 'get_outline' | 'search_content', args: unknown) =>
      reader.read(name, args, abort.signal);
    expect(JSON.stringify(await call('get_outline', {}))).toContain('Index');
    expect(JSON.stringify(await call('search_content', { query: 'marker 3', startPage: 1 }))).toContain('"page":3');
    expect(await call('read_pages', { page: 3 })).toMatchObject({ page: 3, referenceOnly: true });
    expect((await call('read_pages', { page: 2, image: true })).png?.byteLength).toBeGreaterThan(100);
    await expect(call('read_pages', { page: 4 })).rejects.toThrow();
    await expect(call('read_pages', { page: 0 })).rejects.toThrow();
    await expect(call('search_content', { query: '', startPage: 1 })).rejects.toThrow();
    for (let i = 0; i < 6; i++) await call('read_pages', { page: 1 });
    await expect(call('read_pages', { page: 1 })).rejects.toThrow('预算');
    abort.abort();
    await expect(call('get_outline', {})).rejects.toThrow();
  }, 30000);

  it('目录定位窗：起点前留 2 页余量，首尾夹紧', async () => {
    expect(directoryWindow(371, 17)).toEqual([15, 16, 17, 18, 19, 20, 21]);
    expect(directoryWindow(371, 1)).toEqual([1, 2, 3, 4, 5]);
    expect(directoryWindow(371, 371)).toEqual([369, 370, 371]);
  }, 30000);
  it('无内置书签的 PDF 定位返回 null，走既有默认', async () => {
    const ws = await workspace(await textPdf(2));
    expect(ws.findDirectoryPage()).toBeNull();
  }, 30000);
  it('裁剪只保留指定页面并记录原页映射；有字版零图片，只放文件', async () => {
    const ws = await workspace(await textPdf(4));
    const sliced = await ws.slice('1.pdf', [2, 4]); if (!sliced.ok) throw sliced.error;
    expect((await PDFDocument.load(await Bun.file(sliced.value.path).bytes())).getPageCount()).toBe(2);
    expect(sliced.value.originalPages).toEqual([2, 4]);
    expect(sliced.value.images).toEqual([]);
    expect(existsSync(sliced.value.path)).toBe(true);
    expect(existsSync(`${sliced.value.path}.page-1.png`)).toBe(false);
  }, 30000);
  it('混合 PDF 逐页备图，保留文字页和乱序原页映射', async () => {
    const pdf = await PDFDocument.load(await textPdf(3));
    const scan = await PDFDocument.load(await Bun.file(new URL('./fixtures/scanned-lesson-dialect.pdf', import.meta.url)).bytes());
    const [imagePage] = await pdf.copyPages(scan, [0]);
    pdf.insertPage(1, imagePage!);
    const ws = await workspace(await pdf.save());
    expect(ws.extractOriginalPageTexts([2])).toEqual(['']);
    const slice = await ws.slice('7.pdf', [4,1,2]); if (!slice.ok) throw slice.error;
    const result = await ws.prepareImages(slice.value); if (!result.ok) throw result.error;
    expect(result.value.images.map(({page,originalPage}) => [page,originalPage])).toEqual([[3,2]]);
    expect(pdfReadingInstructions(result.value)).toContain('文字页');
    expect(pdfReadingInstructions(result.value)).not.toContain('不需读 PDF');
    const aborted = AbortSignal.abort();
    const stopped = await ws.prepareImages(slice.value, aborted);
    expect(stopped.ok).toBe(false);
    const allText = await ws.slice('8.pdf',[4,3,1]); if (!allText.ok) throw allText.error;
    const other = await ws.prepareImages(allText.value); if (!other.ok) throw other.error;
    expect(other.value.images).toEqual([]);
  }, 30000);
  it('图片页含少量可选文字时仍保留整页视觉输入', async () => {
    const pdf = await PDFDocument.load(await Bun.file(new URL('./fixtures/scanned-lesson-dialect.pdf', import.meta.url)).bytes());
    pdf.getPage(0).drawText('Header', { x: 15, y: 780, font: await pdf.embedFont(StandardFonts.Helvetica) });
    const ws = await workspace(await pdf.save());
    expect(ws.extractOriginalPageTexts([1])).toEqual(['Header']);
    const slice = await ws.slice('6.pdf', [1]); if (!slice.ok) throw slice.error;
    const ready = await ws.prepareImages(slice.value); if (!ready.ok) throw ready.error;
    expect(ready.value.images).toHaveLength(1);
  }, 30000);
  it('扫描版备图推迟到开工：切片只有 PDF，prepareImages 后按切片页序映射原页，网关不运行 OCR', async () => {
    const ws = await workspace(await Bun.file(new URL('./fixtures/scanned-lesson-dialect.pdf', import.meta.url)).bytes());
    const sliced = await ws.slice('1.pdf', [1]); if (!sliced.ok) throw sliced.error;
    expect(sliced.value.images).toEqual([]);
    const ready = await ws.prepareImages(sliced.value); if (!ready.ok) throw ready.error;
    expect(ready.value.images).toHaveLength(1);
    expect(ready.value.images[0]).toMatchObject({ page: 1, originalPage: 1 });
    expect(existsSync(ready.value.images[0]!.path)).toBe(true);
    expect((await Bun.file(ready.value.images[0]!.path).bytes()).subarray(0, 4)).toEqual(new Uint8Array([137, 80, 78, 71]));
    // 幂等：重复备料不重复烘图。
    const again = await ws.prepareImages(sliced.value); if (!again.ok) throw again.error;
    expect(again.value.images).toHaveLength(1);
  }, 30000);
  it('discards an aborted unissued slice, but refuses to clean a different file', async () => {
    const ws = await workspace(await textPdf(2));
    const a = await ws.slice('1.pdf', [1]); if (!a.ok) throw a.error;
    const b = await ws.slice('2.pdf', [2]); if (!b.ok) throw b.error;
    const ready = await ws.prepareImages(b.value); if (!ready.ok) throw ready.error;
    const aborted = await ws.prepareImages(a.value, AbortSignal.abort());
    expect(aborted.ok).toBe(false);
    expect(existsSync(a.value.path)).toBe(false);
    await expect(ws.releaseChapter({ ...ready.value })).rejects.toMatchObject({ code: 'E_PDF_CLEANUP_SCOPE' });
    expect(existsSync(b.value.path)).toBe(true);
    await ws.releaseChapter(ready.value);
    expect(existsSync(b.value.path)).toBe(false);
  }, 30000);
  it('非法、重复页和文件名均拒绝，不静默夹持到合法页', async () => {
    const ws = await workspace(await textPdf(2));
    for (const [name, pages] of [['1.pdf', [3]], ['1.pdf', [1, 1]], ['../1.pdf', [1]], ['1.pdf', []]] as const) {
      const result = await ws.slice(name, [...pages]); expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('E_PDF_PAGE_RANGE_INVALID');
    }
  }, 30000);
  it('全部文件先准备；一个 Worker 连续处理两课；迟到工具拒绝；完成后清理整目录', async () => {
    const repo = new DrizzleLearnerRepository(':memory:'); repos.push(repo);
    const db = drizzle(repo.getRawDb(), { schema });
    const paths: string[] = [];
    let previous: McpChapterScope | undefined;
    async function submitChapterText(scope: McpChapterScope, pdfPath: string | undefined, originalPages: readonly number[]) {
      if (!pdfPath) throw new Error('Missing chapter PDF');
      paths.push(pdfPath);
      await submitPage(scope, originalPages[0]!);
      expect(db.select().from(schema.textbookArticles).all()).toHaveLength(paths.length - 1);
    }
    const harness = harnessInjection(repo, new Map<string, ChapterScript>([
      ['a', async (scope, job) => { await submitChapterText(scope, job.pdfFile?.path, job.pdfFile?.originalPages ?? []); }],
      ['b', async (scope, job) => {
        await submitChapterText(scope, job.pdfFile?.path, job.pdfFile?.originalPages ?? []);
        if (previous) {
          const late = await previous.submission.execute('articles', { items: [{ text: '旧轮次污染' }] }, 'rpc-late');
          expect(late.ok ? '' : late.error.code).toBe('E_SUBMISSION_SCOPE_INVALID');
        }
        previous = scope;
      }],
    ]));
    const result = await repo.executeTextbookPipeline({userId:'pdf-owner',title:'文件教材',documentId:'file-book',tocEntries:[{id:'a',title:'第一课',level:'lesson',startPage:1,endPage:1},{id:'b',title:'第二课',level:'lesson',startPage:2,endPage:2}],pdf:await textPdf(2),poolSize:1,modelRetries:0,...harness.extra});
    expect(result.ok && result.value.successfulLessons).toBe(2);
    expect(harness.driver.asks).toHaveLength(2); expect(harness.driver.finishes).toHaveLength(1);
    expect(db.select().from(schema.textbookArticles).all().map(row=>row.text)).toEqual(['PDF page marker 1','PDF page marker 2']);
    expect(paths.every(path => !existsSync(path))).toBe(true);
  },30000);
  it('章节页码越界仅该章失败，其他章事务继续完成', async () => {
    const repo = new DrizzleLearnerRepository(':memory:'); repos.push(repo);
    const harness = harnessInjection(repo, new Map<string, ChapterScript>([['a', async (scope, job) => {
      const groups = job.pdfFile!.originalPages.map(page => ({ page, kind: 'articles', count: 1, anchors: [`PDF page marker ${page}`] }));
      const plan = await scope.submission.execute('inventory', { groups }, 'all-pages');
      if (!plan.ok) throw plan.error;
      await scope.submission.execute('articles', { items: groups.map(g => ({ text: g.anchors[0] })) }, 'articles');
    }]]));
    const result = await repo.executeTextbookPipeline({userId:'owner',title:'页码核对',tocEntries:[{id:'a',title:'有效章节',level:'lesson',startPage:1,endPage:1},{id:'b',title:'越界章节',level:'lesson',startPage:3,endPage:4}],pdf:await textPdf(2),modelRetries:0,...harness.extra});
    expect(result.ok && [result.value.successfulLessons,result.value.failedLessons]).toEqual([1,1]);
    expect(harness.driver.asks).toHaveLength(1);
  },30000);
  it('取消后不提交暂存内容，先关闭会话再删除任务 PDF', async () => {
    const repo = new DrizzleLearnerRepository(':memory:'); repos.push(repo);
    const controller = new AbortController();
    let path = '', fileExistedAtFinish = false;
    const driver = stubPoolDriver();
    const finishing = driver.finish.bind(driver);
    driver.finish = (async (lease: AgentPoolLease) => { fileExistedAtFinish = existsSync(path); return finishing(lease); }) as typeof driver.finish;
    const harnessWithDriver = harnessInjection(repo, new Map<string, ChapterScript>([['a', async (scope, job) => {
      path = job.pdfFile?.path ?? '';
      expect(existsSync(path)).toBe(true);
      await submitPage(scope, 1);
      controller.abort();
    }]]), driver);
    const result = await repo.executeTextbookPipeline({userId:'owner',title:'取消教材',tocEntries:[{id:'a',title:'当前课',level:'lesson',startPage:1,endPage:1}],pdf:await textPdf(1),signal:controller.signal,modelRetries:0,...harnessWithDriver.extra});
    expect(result.ok).toBe(false); if(!result.ok) expect(result.error.code).toBe('E_CANCELLED');
    expect(fileExistedAtFinish).toBe(true); expect(existsSync(path)).toBe(false); expect(driver.finishes).toHaveLength(1);
    expect(drizzle(repo.getRawDb(),{schema}).select().from(schema.textbookArticles).all()).toHaveLength(0);
  },30000);
});

for (const queueCapacity of [1, 2]) {
  it('bounds on-disk PDF slices by one active session plus queue capacity ' + queueCapacity, async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const files: string[] = [];
    const counts: number[] = [];
    const prevGone: boolean[] = [];
    const ids = ['a','b','c','d','e','f'];
    const script: ChapterScript = async (scope, job) => {
      const file = job.pdfFile!;
      const directory = dirname(file.path);
      if (files.length) prevGone.push(!existsSync(files.at(-1)!));
      files.push(file.path);
      expect(existsSync(file.path)).toBe(true);
      counts.push(readdirSync(directory).filter(name => name.endsWith('.pdf')).length);
      await submitPage(scope, file.originalPages[0]!);
    };
    const harness = harnessInjection(repo,new Map(ids.map(id => [id,script])));
    const atRenew: boolean[] = [];
    harness.driver.renew = async () => { atRenew.push(existsSync(files.at(-1)!)); };
    const result = await repo.executeTextbookPipeline({
      userId:'owner',title:'长教材',documentId:'pdf-queue',
      tocEntries:ids.map((id,i)=>({id,title:id,level:'lesson',startPage:i+1,endPage:i+1})),
      pdf:await textPdf(ids.length),poolSize:1,queueCapacity,modelRetries:0,...harness.extra,
    });
    expect(result.ok && result.value.successfulLessons).toBe(ids.length);
    expect(Math.max(...counts)).toBeLessThanOrEqual(queueCapacity + 1);
    expect(atRenew).toEqual(Array(ids.length-1).fill(true));
    expect(prevGone).toEqual(Array(ids.length-1).fill(true));
    expect(files.every(path=>!existsSync(path))).toBe(true);
  }, 30000);
}

it('sends scanned images and searchable page text in one chapter request', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  repos.push(repo);
  const pdf = await PDFDocument.load(await textPdf(1));
  const scan = await PDFDocument.load(await Bun.file(new URL('./fixtures/scanned-lesson-dialect.pdf', import.meta.url)).bytes());
  const [image] = await pdf.copyPages(scan, [0]);
  pdf.addPage(image!);
  const harness = harnessInjection(repo, new Map<string, ChapterScript>([['a', scope => submitPage(scope, 1, true)]]));
  const seen: string[] = [];
  harness.driver.ask = async (_lease, prompt, pages) => {
    seen.push(prompt, pages?.[0]?.label ?? '', String(pages?.[0]?.png[0]));
    return { text: 'done', stopReason: 'completed' };
  };
  const result = await repo.executeTextbookPipeline({
    userId:'owner', title:'mixed', documentId:'mixed', poolSize:1, modelRetries:0, pdf:await pdf.save(),
    tocEntries:[{id:'a',title:'first',level:'lesson',startPage:1,endPage:2}],...harness.extra,
  });
  expect(result.ok && result.value.successfulLessons).toBe(1);
  expect(seen[0]).toContain('PDF page marker 1');
  expect(seen[0]).not.toContain('.pdf.page-');
  expect(seen[0]).not.toContain('自行读取本轮文件');
  expect(seen[0]).toContain('专名');
  expect(seen[0]).toContain('TEXTBOOK');
  expect(seen.slice(1)).toEqual(['原PDF第2页','137']);
}, 30000);

it('refuses missing or over-budget chapter images without sending a partial lesson', async () => {
  const ws = await workspace(await Bun.file(new URL('./fixtures/scanned-lesson-dialect.pdf', import.meta.url)).bytes());
  const sliced = await ws.slice('1.pdf', [1]);
  if (!sliced.ok) throw sliced.error;
  const ready = await ws.prepareImages(sliced.value);
  if (!ready.ok) throw ready.error;
  const path = ready.value.images[0]!.path;
  const read = () => readChapterImages(ready.value, new AbortController().signal);
  await truncate(path, 0);
  await expect(read()).rejects.toMatchObject({ code:'E_CHAPTER_IMAGE_MISSING' });
  await truncate(path, 32 * 1024 * 1024 + 1);
  await expect(read()).rejects.toMatchObject({ code:'E_CHAPTER_IMAGE_BUDGET' });
}, 30000);
