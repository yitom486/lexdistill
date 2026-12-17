import { BusinessError, err, ok, translateToBusinessError, type Result } from '@lexdistill/shared';
import type { LessonExtractionJob } from '../lesson-batch-extractor.js';
import type { PdfTaskFile, PdfTaskWorkspace } from './pdf-task-workspace.js';

type Slice = Result<PdfTaskFile, BusinessError>;
type Plan = { name: string; first: number; last: number };

// Keep just the page ranges for the book. Only active chapters and the bounded lookahead own files.
// Serialize copyPages on the source document. Rendering still runs on the slot that requested the chapter.
export class PdfChapterQueue {
  private readonly plans = new Map<string, Plan>();
  private readonly queued = new Map<string, Promise<Slice>>();
  private readonly stop = new AbortController();
  private readonly signal: AbortSignal;
  private tail = Promise.resolve();

  constructor(private readonly workspace: PdfTaskWorkspace, private readonly capacity: number, signal: AbortSignal) {
    this.signal = AbortSignal.any([signal, this.stop.signal]);
  }

  add(id: string, plan: Plan) {
    this.plans.set(id, plan);
  }

  private schedule(id: string, plan: Plan) {
    this.plans.delete(id);
    const result = this.tail.then(async (): Promise<Slice> => {
      if (this.signal.aborted) return err(new BusinessError('E_CANCELLED', '教材处理已取消', 'TOOL_EXECUTION'));
      const pages = Array.from({ length: plan.last - plan.first + 1 }, (_, index) => plan.first + index);
      return this.workspace.slice(plan.name, pages, this.signal);
    }).catch((cause: unknown) => err(translateToBusinessError(cause, {
      category: 'TOOL_EXECUTION', fallbackMessage: '章节 PDF 裁剪失败。',
    })));
    this.tail = result.then(() => undefined);
    return result;
  }

  async prepare(job: LessonExtractionJob): Promise<Result<LessonExtractionJob, BusinessError>> {
    const id = job.lessonId;
    const plan = this.plans.get(id);
    const slice = plan ? this.schedule(id, plan) : this.queued.get(id);
    if (!slice) return err(new BusinessError('E_PDF_PAGE_RANGE_INVALID', '未找到章节页码计划', 'VALIDATION'));
    this.queued.delete(id);
    for (const [next, range] of this.plans) {
      if (this.queued.size >= this.capacity || this.signal.aborted) break;
      this.queued.set(next, this.schedule(next, range));
    }
    const file = await slice;
    if (!file.ok) return err(file.error);
    const prepared = await this.workspace.prepareImages(file.value, this.signal);
    if (!prepared.ok) return err(prepared.error);
    const pdfFile = prepared.value;
    const scanned = new Set(pdfFile.images.map(image => image.originalPage));
    const searchable = pdfFile.originalPages.filter(page => !scanned.has(page));
    const text = searchable.length ? this.workspace.extractOriginalPageTexts(searchable, this.signal) : [];
    if (!text || text.length !== searchable.length || text.some(value => !value.trim())) {
      return err(new BusinessError('E_PDF_TEXT_MISSING', '章节文字不完整，未发起模型请求。', 'TOOL_EXECUTION'));
    }
    return ok({ ...job, pdfFile, pageTexts: new Map(searchable.map((page, i) => [page, text[i]!])), text: text.map((value, i) => '原PDF第' + searchable[i] + '页：\n' + value).join('\n\n') });
  }

  async close() {
    this.stop.abort();
    await this.tail;
    this.queued.clear();
    this.plans.clear();
  }
}
