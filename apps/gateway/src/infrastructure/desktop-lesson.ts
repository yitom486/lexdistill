import { z } from 'zod';
import type { ChapterAttempt } from '@lexdistill/storage-sqlite';
import type { TextbookContentChange } from '@lexdistill/document-model';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { NativeLesson } from './repositories/library.js';

export type LessonRequest = ChapterAttempt & { changes: readonly TextbookContentChange[] };
const count = z.number().int().nonnegative().safe();
const saved = z.object({
  userId: z.string(), taskId: z.string(), attemptId: z.string(),
  receipt: z.object({
    documentId: z.string(), lessonId: z.string(), allLessonsReady: z.boolean(),
    stats: z.object({ vocabCount: count, grammarCount: count, exerciseCount: count, hasPassage: z.boolean() }).strict(),
  }).strict(),
}).strict();
const rejected = z.object({ error: z.string() }).strict();

function failed(code: string) {
  switch (code) {
    case 'E_CONTENT_MISSING': return err(new BusinessError(code, '本章还没有保存任何内容。', 'VALIDATION', true));
    case 'E_CONTENT_FORMAT_INVALID': return err(new BusinessError(code, '内容格式不正确，请核对字段和练习答案。', 'VALIDATION', true));
    case 'E_CONTENT_CONFLICT': return err(new BusinessError(code, '本课已有相同内容，请读取后用 ref 修改。', 'VALIDATION', true));
    case 'E_CONTENT_REF_STALE': return err(new BusinessError(code, '待修改内容已经变化，请重新读取本课内容。', 'VALIDATION', true));
    case 'stale': return err(new BusinessError('E_CHAPTER_STALE', '章节请求已失效，请核对任务。', 'AGENT_RUNTIME'));
    case 'missing': return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的教材。', 'LEARNER_STATE'));
    case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '教材或章节信息无效，请重新核对。', 'VALIDATION'));
    case 'E_LESSON_NOT_SENT': return err(new BusinessError(code, '本章未能发送到本机存储，请检查桌面连接和章节大小。', 'DATABASE'));
    case 'E_LESSON_ROLLBACK': return err(new BusinessError(code, '本次整章写入已撤回，已保存版本保留。', 'DATABASE', true));
    default: return err(new BusinessError('E_LESSON_UNCONFIRMED', '未能确认整章保存结果，已保留任务。请先核对已保存章节和待确认请求。', 'DATABASE'));
  }
}

export function createNativeLesson(send: (request: LessonRequest) => Promise<unknown>): NativeLesson {
  return async (scope, changes) => {
    const value = await send({ ...scope, changes });
    const problem = rejected.safeParse(value);
    if (problem.success) return failed(problem.data.error);
    const parsed = saved.safeParse(value);
    if (!parsed.success) return failed('unknown');
    const { userId, taskId, attemptId, receipt } = parsed.data;
    if (userId !== scope.userId || taskId !== scope.taskId || attemptId !== scope.attemptId
      || receipt.documentId !== scope.documentId || receipt.lessonId !== scope.chapterId) return failed('unknown');
    return ok(receipt);
  };
}
