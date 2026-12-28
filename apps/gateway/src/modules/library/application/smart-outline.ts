import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  planTextbookTasks,
  TocEntrySchema,
  validateTocPageOrder,
  type SmartOutline,
  type TocEntry,
} from '@lexdistill/document-model';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { ContentRepository } from '../ports.js';
import type { PdfTaskWorkspace } from './pdf-import/pdf-task-workspace.js';

const key = randomBytes(32);

export async function checkNewSmartSource(repo: ContentRepository, userId: string, pdf: Uint8Array) {
  const fingerprint = createHash('sha256').update(pdf).digest('hex');
  const existing = await repo.findTextbookIdByFingerprint(userId, fingerprint);
  if (!existing.ok) return existing;
  if (existing.value) {
    return err(
      new BusinessError('E_SMART_EXISTING', '教材已存在，请重新检测并使用已保存目录。', 'VALIDATION')
    );
  }
  return ok(fingerprint);
}

// A review of one PDF must never start another file at the same path.
export function smartProof(userId: string, fingerprint: string, entries: TocEntry[]) {
  const payload = JSON.stringify([userId, fingerprint, TocEntrySchema.array().parse(entries)]);
  return createHmac('sha256', key).update(payload).digest('hex');
}

const review = (reason: string): Extract<SmartOutline, { kind: 'review' }> => ({ kind: 'review', reason });
const simplify = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s.…·•]+/gu, '');
const contents = /^(?:tableofcontents|contents|目录|目錄|目次|もくじ|차례|목차)/u;
const special =
  /(?:附录|附錄|答案|解答|付録|索引|正解|解説|부록|정답|해설|찾아보기|answer\s*key|appendix|appendices|solutions|index\b)/iu;

interface Proposal {
  entries: TocEntry[];
  tocEndPage: number;
  pageOffset?: number | undefined;
}

export type SmartMapping =
  { kind: 'review'; reason: string } | { kind: 'mapped'; entries: TocEntry[]; roots: number[] };
function mapPages(proposal: Proposal, pageCount: number): SmartMapping {
  const { entries, tocEndPage } = proposal;
  const validated = validateTocPageOrder(entries);
  if (!validated.ok) return review(validated.error.userMessage);
  const offset = proposal.pageOffset ?? tocEndPage;
  const mapped: TocEntry[] = [];
  const branch: TocEntry[] = [];
  for (const entry of entries) {
    while (branch.length && branch.at(-1)?.id !== entry.parentId) branch.pop();
    if (
      (entry.parentId && !branch.length) ||
      branch.some(
        (parent) => parent.endPage !== undefined && (entry.endPage ?? entry.startPage) > parent.endPage
      )
    ) {
      return review('父级目录与子项的顺序或页码冲突，请核对层级。');
    }
    branch.push(entry);
    const startPage = entry.startPage + offset;
    const endPage = entry.endPage === undefined ? undefined : entry.endPage + offset;
    if (
      startPage <= tocEndPage ||
      (endPage ?? startPage) > pageCount ||
      startPage < (mapped.at(-1)?.startPage ?? 1)
    )
      return review('目录与 PDF 页码不一致，请核对正文起始页。');
    mapped.push({ ...entry, startPage, ...(endPage !== undefined ? { endPage } : {}) });
  }
  const planned = planTextbookTasks(mapped);
  if (!planned.ok) return review(planned.error.userMessage);
  const tasks = planned.value;
  const covered = new Set(tasks.flatMap((task) => [...task.ancestors, ...task.entries]));
  if (covered.size !== mapped.length) return review('存在无法分配到章节的目录项，请核对层级。');
  if (tasks.length < 2 || tasks[0]?.root.startPage !== tocEndPage + 1) {
    return review('无法用多个章节确认正文起点，请核对目录末页和正文首页。');
  }
  for (const [index, task] of tasks.entries()) {
    const end = (tasks[index + 1]?.root.startPage ?? pageCount + 1) - 1;
    if (
      task.root.startPage > end ||
      (task.root.endPage !== undefined && task.root.endPage !== end) ||
      task.entries.some((e) => e.startPage < task.root.startPage || (e.endPage ?? e.startPage) > end)
    ) {
      return review('章节存在同页起点、范围重叠或空缺，请核对章节边界。');
    }
    task.root.endPage = end;
  }

  const indices = new Map(mapped.map((entry, i) => [entry.id, i]));
  return { kind: 'mapped', entries: mapped, roots: tasks.map((t) => indices.get(t.root.id)!) };
}

export function assessSmartOutline(
  userId: string,
  fingerprint: string,
  workspace: PdfTaskWorkspace,
  pages: number[],
  proposal: Proposal,
  signal: AbortSignal,
  prepared?: SmartMapping
): SmartOutline {
  const { entries, tocEndPage } = proposal;
  const titles = new Set<string>();
  for (const entry of entries) {
    const title = simplify(entry.title);
    if (!title || titles.has(title) || !/\p{L}/u.test(title))
      return review('标题重复或缺少可核对的文字，请检查目录。');
    if (special.test(entry.title)) return review('目录含答案、附录或索引，请选择要提取的范围。');
    titles.add(title);
  }
  const mapping = prepared ?? mapPages(proposal, workspace.pageCount);
  if (mapping.kind === 'review') return mapping;
  const mapped = mapping.entries;
  const tasks = mapping.roots.map((i) => ({ root: mapped[i]! }));
  // Only accept a complete, ordered text match, including every printed page number.
  const raw = workspace.extractOriginalPageTexts(
    pages.filter((p) => p <= tocEndPage),
    signal
  );
  const lines = raw?.flatMap((page) => page.split(/\r?\n/).map(simplify).filter(Boolean)) ?? [];
  const marker = lines.findIndex((line) => contents.test(line));
  const expected = entries.map((e) => simplify(e.title) + e.startPage).join('');
  if (marker < 0 || lines.slice(marker).join('').replace(contents, '') !== expected) {
    return review('无法从 PDF 文字完整核对目录标题和页码，请检查漏项或扫描页。');
  }
  const headings = workspace.extractOriginalPageTexts(
    tasks.map((t) => t.root.startPage),
    signal
  );
  for (const [index, { root }] of tasks.entries()) {
    const heading = headings?.[index]?.split(/\r?\n/).map(simplify).find(Boolean);
    if (!heading || heading !== simplify(root.title)) {
      return review('PDF 第 ' + root.startPage + ' 页的标题与「' + root.title + '」无法对应，请检查页码。');
    }
  }
  const token = smartProof(userId, fingerprint, mapped);
  return { kind: 'ready', entries: mapped, token };
}
