import { z } from 'zod';
import { SaveTextbookOutlineResultSchema, TocEntrySchema } from '@lexdistill/document-model';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { NativeCheckpoints } from './repositories/library.js';

type Open = Parameters<NativeCheckpoints['openTextbookImport']>[0];
type Finish = Parameters<NativeCheckpoints['finishTextbookImport']>[0];
export type CheckpointRequest = (Open & { operation: 'openTextbookImport' })
  | (Finish & { operation: 'finishTextbookImport' });

const task = z.object({
  id: z.string().min(1), userId: z.string(), documentId: z.string(),
  sourceKind: z.literal('pdf'), filename: z.string().min(1),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
});
const opened = z.object({
  task: task.extend({ status: z.literal('processing') }).strict(),
  outline: SaveTextbookOutlineResultSchema.omit({ entries: true }).strict(),
  committed: z.array(z.string()),
}).strict();
const finished = z.object({
  task: task.extend({ status: z.enum(['done', 'failed']), lessons: z.number().int().nonnegative().optional(),
    error: z.string().optional() }).strict(),
}).strict();

function failure(value: unknown) {
  const problem = z.object({ error: z.string() }).strict().safeParse(value);
  const code = problem.success ? problem.data.error : undefined;
  switch (code) {
    case 'E_CHAPTER_PENDING': return err(new BusinessError(code, '本教材有模型请求待确认，可能已计费。请先核对请求，未自动重发。', 'AGENT_RUNTIME'));
    case 'E_CHAPTER_RECEIPT': return err(new BusinessError(code, '章节提交记录与学习内容不一致，已停止提取。', 'DATABASE'));
    case 'E_TEXTBOOK_LANGUAGE_CONFLICT': return err(new BusinessError(code, '教材语种与已保存内容不同。', 'VALIDATION'));
    case 'E_SOURCE_FILE_CONFLICT': return err(new BusinessError(code, '所选文件与已保存教材不同。', 'VALIDATION'));
    case 'E_TOC_SLOT_CONFLICT': return err(new BusinessError(code, '请核对目录，保留已保存的章节。', 'VALIDATION'));
    case 'stale': return err(new BusinessError('E_CHAPTER_STALE', '导入任务已变化，请重新核对章节。', 'AGENT_RUNTIME'));
    case 'missing': return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的教材。', 'LEARNER_STATE'));
    case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '教材导入信息无效，请重新核对。', 'VALIDATION'));
    default: return err(new BusinessError('E_CHAPTER_WRITE', '无法确认教材导入任务状态，请先核对已保存的章节。', 'DATABASE'));
  }
}

export function createNativeCheckpoints(send: (request: CheckpointRequest) => Promise<unknown>): NativeCheckpoints {
  return {
    async openTextbookImport(input) {
      // The scheduler also carries sortOrder. The host derives ordering from the array.
      const entries = TocEntrySchema.array().safeParse(input.entries);
      if (!entries.success) return failure({ error: 'invalid' });
      const value = await send({ ...input, language: input.language ?? 'ja', entries: entries.data, operation: 'openTextbookImport' });
      const parsed = opened.safeParse(value);
      if (!parsed.success) return failure(value);
      const { task, outline, committed } = parsed.data;
      const ids = new Set(input.chapterIds);
      if (task.userId !== input.userId || task.documentId !== input.documentId
        || outline.documentId !== input.documentId || outline.title !== input.title.trim()
        || outline.totalEntries !== ids.size || ids.size !== input.chapterIds.length
        || outline.lessonCount < 1 || outline.lessonCount > ids.size || outline.minPage > outline.maxPage
        || committed.some(id => !ids.delete(id))) return failure(undefined);
      return ok(parsed.data);
    },
    async finishTextbookImport(input) {
      const value = await send({ ...input, operation: 'finishTextbookImport' });
      const parsed = finished.safeParse(value);
      if (!parsed.success) return failure(value);
      const { task } = parsed.data;
      if (task.userId !== input.userId || task.documentId !== input.documentId || task.id !== input.taskId
        || task.status !== input.status || task.lessons !== input.lessons || task.error !== input.error) return failure(undefined);
      return ok(task);
    },
  };
}
