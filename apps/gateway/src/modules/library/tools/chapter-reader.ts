import { z } from 'zod';
import type { TocEntry } from '@lexdistill/document-model';
import type { PdfTaskWorkspace } from '../application/pdf-import/pdf-task-workspace.js';

const page = z.number().int().positive();
export const readTools = {
  get_outline: {
    description: '分页查看当前 PDF 的目录及物理页范围。offset 从 0 开始。',
    schema: z.object({ offset: z.number().int().nonnegative().optional() }).strict(),
  },
  search_content: {
    description: '从 startPage 起查本书连续 12 页文字层，返回命中片段和无文字页。扫描页需查图。',
    schema: z.object({ startPage: page, query: z.string().trim().min(1).max(100) }).strict(),
  },
  read_pages: {
    description: '读本书一页，page 是原 PDF 物理页。image 为 true 或无文字时返回页图。章外仅供核对。',
    schema: z.object({ page, image: z.boolean().optional() }).strict(),
  },
  inspect_saved_content: {
    description: '按类别查看本章当前草稿和已有内容、短引用及清点进度。每次 10 项。暂存不代表已入库。',
    schema: z.object({
      kind: z.enum(['vocabulary', 'grammar', 'sentences', 'articles', 'material', 'exercises']),
      offset: z.number().int().nonnegative().optional(),
    }).strict(),
  },
};
export type ReadTool = keyof typeof readTools;
type SourceTool = Exclude<ReadTool, 'inspect_saved_content'>;
type Source = Pick<PdfTaskWorkspace, 'pageCount' | 'extractOriginalPageTexts' | 'renderOriginalPage'>;
type OutlineItem = Pick<TocEntry, 'title' | 'startPage' | 'endPage'>;

// Owned by a chapter job, not a model attempt. A retry cannot reset the reading budget.
export class ChapterReader {
  private reads = 8;
  private searches = 4;
  constructor(private readonly source: Source, private readonly toc: readonly OutlineItem[],
    private readonly first: number, private readonly last: number) {}

  private check(page: number) {
    if (page > this.source.pageCount) throw new Error('超出原书页码范围');
  }

  async read(name: SourceTool, input: unknown, signal: AbortSignal): Promise<Record<string, unknown> & { png?: Uint8Array }> {
    signal.throwIfAborted();
    if (name === 'get_outline') {
      const { offset = 0 } = readTools.get_outline.schema.parse(input);
      const entries = this.toc.slice(offset, offset + 40).map(({ title, startPage, endPage }) =>
        ({ title: title.slice(0, 200), startPage, endPage }));
      return { pageCount: this.source.pageCount, chapter: [this.first, this.last], total: this.toc.length, entries };
    }
    if (name === 'search_content') {
      const { startPage, query } = readTools.search_content.schema.parse(input);
      this.check(startPage);
      if (!this.searches) throw new Error('查找预算已用尽');
      this.searches--;
      const pages = Array.from({ length: Math.min(12, this.source.pageCount - startPage + 1) }, (_, i) => startPage + i);
      const texts = this.source.extractOriginalPageTexts(pages, signal);
      if (!texts) throw new Error('无法读取文字层');
      const hits: { page: number; excerpt: string }[] = [], noText: number[] = [];
      const needle = query.normalize('NFKC').toLowerCase();
      texts.forEach((raw, index) => {
        const page = pages[index]!;
        if (!raw.trim() || raw.includes('�')) { noText.push(page); return; }
        const text = raw.normalize('NFKC');
        const at = text.toLowerCase().indexOf(needle);
        if (at >= 0) hits.push({ page, excerpt: text.slice(Math.max(0, at - 80), at + needle.length + 80) });
      });
      return { hits, noText, through: pages.at(-1), searchesLeft: this.searches };
    }
    const { page, image } = readTools.read_pages.schema.parse(input);
    this.check(page);
    if (!this.reads) throw new Error('查页预算已用尽');
    this.reads--;
    const info = { page, referenceOnly: page < this.first || page > this.last, readsLeft: this.reads };
    const text = image ? '' : this.source.extractOriginalPageTexts([page], signal)?.[0];
    if (text === undefined) throw new Error('无法读取文字层，请显式查图');
    if (text.trim() && !text.includes('�')) return { ...info, text: text.slice(0, 6000), truncated: text.length > 6000 };
    const png = await this.source.renderOriginalPage(page);
    signal.throwIfAborted();
    return { ...info, png };
  }
}
