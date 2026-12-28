import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import type { TextbookPipelineJobSnapshot } from '@lexdistill/protocol';
import type { TocEntry } from '@lexdistill/document-model';
import type { TextbookPlan } from '../modules/library/application/textbook-pipeline.js';
import { desktopOwner as userId } from './desktop-owner.js';

type Plan = { kind: 'plan'; documentId: string; language: string; tocEntries: readonly TocEntry[] };
type Access = {
  kind: 'access';
  intent: 'read' | 'watch' | 'cancel';
  owner: string;
  jobId: string;
  documentId: string;
  status: TextbookPipelineJobSnapshot['status'];
  lessonIds: readonly string[];
  saved: string[];
  failed: string[];
  finished: boolean;
};
export type ImportJobsRequest = { operation: 'studyImportJobs'; userId: string; query: Plan | Access };
const unavailable = () =>
  new BusinessError('E_IMPORT_STATE', '本机无法确认教材提炼进度，请刷新后核对。', 'DATABASE', true);

export function createDesktopImportJobs(send: (request: ImportJobsRequest) => Promise<unknown>) {
  async function run(query: Plan | Access) {
    const raw = await send({ operation: 'studyImportJobs', userId, query });
    const error = z.object({ error: z.string() }).strict().safeParse(raw);
    if (error.success) {
      if (error.data.error === 'missing')
        throw new BusinessError('E_NOT_FOUND', '未找到当前学员的教材或任务。', 'LEARNER_STATE');
      if (error.data.error === 'invalid' && query.kind === 'plan')
        throw new BusinessError(
          'E_TOC_INVALID',
          '目录层级、条目编号或物理页码不正确，请核对目录。',
          'VALIDATION'
        );
      throw unavailable();
    }
    const receipt = z
      .object({ operation: z.literal('studyImportJobs'), userId: z.literal(userId), data: z.unknown() })
      .strict()
      .safeParse(raw);
    if (!receipt.success) throw unavailable();
    return receipt.data.data;
  }

  async function plan(
    documentId: string,
    language: string,
    tocEntries: readonly TocEntry[]
  ): Promise<TextbookPlan> {
    const index = z.number().int().nonnegative().lt(tocEntries.length);
    const result = z
      .object({
        kind: z.literal('plan'),
        documentId: z.literal(documentId),
        language: z.literal(language),
        tasks: z
          .array(z.object({ root: index, rows: z.array(index).min(1), ancestors: z.array(index) }).strict())
          .min(1),
        ends: z.array(z.number().int().positive().nullable()).length(tocEntries.length),
      })
      .strict()
      .safeParse(await run({ kind: 'plan', documentId, language, tocEntries }));
    if (!result.success) throw unavailable();
    const toc = tocEntries.map((entry, i) => {
      const endPage = result.data.ends[i];
      if (endPage != null && endPage < entry.startPage) throw unavailable();
      // Preserve the v1 inputVersion property order for existing checkpoints.
      return Object.freeze({
        ...entry,
        title: entry.title.trim(),
        ...(endPage != null ? { endPage } : {}),
        sortOrder: i + 1,
      });
    });
    const at = (i: number) => {
      const e = toc[i];
      if (!e) throw unavailable();
      return e;
    };
    const covered = new Set<number>();
    const parents = new Set<number>();
    const tasks = result.data.tasks.map(({ root, rows, ancestors }) => {
      if (!rows.includes(root)) throw unavailable();
      for (const i of rows) {
        if (covered.has(i)) throw unavailable();
        covered.add(i);
      }
      for (const i of ancestors) parents.add(i);
      return { root: at(root), entries: rows.map(at), ancestors: ancestors.map(at) };
    });
    if (covered.size + parents.size !== toc.length || [...parents].some((i) => covered.has(i)))
      throw unavailable();
    return { toc, tasks };
  }

  async function access(
    job: TextbookPipelineJobSnapshot,
    lessonIds: readonly string[],
    intent: Access['intent']
  ) {
    const { jobId, documentId, status } = job;
    const raw = await run({
      kind: 'access',
      intent,
      owner: job.userId,
      jobId,
      documentId,
      status,
      lessonIds,
      saved: Object.entries(job.lessonStages ?? {})
        .filter(([, stage]) => stage === 'saved')
        .map(([id]) => id),
      failed: job.failedLessons.map((item) => item.lessonId),
      finished: job.finishedAt !== undefined,
    });
    const data = z
      .object({
        kind: z.literal('access'),
        intent: z.literal(intent),
        jobId: z.literal(jobId),
        documentId: z.literal(documentId),
        status: z.literal(status),
        totalLessons: z.literal(job.totalLessons),
        doneLessons: z.literal(job.doneLessons),
        successfulLessons: z.literal(job.successfulLessons),
        abort: z.boolean(),
      })
      .strict()
      .safeParse(raw);
    if (!data.success || data.data.abort !== (intent === 'cancel' && status === 'running'))
      throw unavailable();
    return data.data.abort;
  }
  return { plan, access };
}
