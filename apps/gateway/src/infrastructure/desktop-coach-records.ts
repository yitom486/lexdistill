import { z } from 'zod';
import { GeneratedQuestionSchema, QuizGradingResultSchema, TargetLanguageSchema, type TargetLanguageCode } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { CoachEvent, CoachRecords } from '../modules/learning-progress/application/coach-records.js';

export type CoachRequest =
  | { operation: 'studyMistakes'; userId: string; language?: TargetLanguageCode | undefined; resolved?: boolean | undefined; limit: number }
  | { operation: 'studyResolve'; userId: string; mistakeId: string }
  | { operation: 'studyRecord'; userId: string; requestId: string; event: CoachEvent };

const id = z.string().min(1);
const count = z.number().int().nonnegative().safe();
const mistake = z.object({
  id, userId: id, questionId: id, question: GeneratedQuestionSchema, lastUserSubmission: z.string(),
  lastGrading: QuizGradingResultSchema, recordedAt: id, lastRetriedAt: id.optional(), retryCount: count,
  consecutiveCorrect: count, isResolved: z.boolean(),
}).strict().refine(m => m.questionId === m.question.id && m.lastGrading.questionId === m.questionId &&
  m.lastGrading.userSubmission === m.lastUserSubmission);

function rejected(reply: unknown) {
  const result = z.object({ error: z.enum(['stale', 'missing', 'invalid', 'bank']) }).strict().safeParse(reply);
  switch (result.success ? result.data.error : undefined) {
    case 'missing': return err(new BusinessError('E_NOT_FOUND', '当前档案或语种下没有这条记录。', 'LEARNER_STATE', false));
    case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '请核对题目、作答、批改结果及语种。', 'VALIDATION', false));
    case 'stale': return err(new BusinessError('E_PROGRESS_CONFLICT', '同一请求的学习记录已变化，请先核对进度。', 'LEARNER_STATE', false));
    case 'bank': return err(new BusinessError('E_BANK_ANSWER_REQUIRED', '题库作答必须通过试卷入口提交和判分。', 'VALIDATION', false));
    default: return err(new BusinessError('E_PROGRESS_UNCONFIRMED', '无法确认学习记录是否已写入，请先刷新核对。', 'DATABASE', false));
  }
}

export function createCoachRecords(send: (input: CoachRequest) => Promise<unknown>): CoachRecords {
  return {
    async mistakes(userId, language, resolved, limit = 20) {
      const reply = await send({ operation: 'studyMistakes', userId, language, resolved, limit });
      const parsed = z.object({
        operation: z.literal('studyMistakes'), userId: z.literal(userId),
        language: language ? z.literal(language) : TargetLanguageSchema,
        resolved: z.literal(resolved ?? null), limit: z.literal(limit), items: mistake.array().max(limit),
      }).strict().refine(({ items }) => new Set(items.map(m => m.id)).size === items.length &&
        items.every(m => m.userId === userId && (resolved === undefined || m.isResolved === resolved))
      ).safeParse(reply);
      return parsed.success ? ok(parsed.data.items)
        : err(new BusinessError('E_STUDY_READ', '无法核对本机错题记录，请刷新后重试。', 'DATABASE'));
    },
    async resolve(userId, mistakeId) {
      const reply = await send({ operation: 'studyResolve', userId, mistakeId });
      const parsed = z.object({
        operation: z.literal('studyResolve'), userId: z.literal(userId), mistakeId: z.literal(mistakeId), resolved: z.literal(true),
      }).strict().safeParse(reply);
      return parsed.success ? ok({ mistakeId, resolved: true }) : rejected(reply);
    },
    async record(userId, requestId, event) {
      const reply = await send({ operation: 'studyRecord', userId, requestId, event });
      const parsed = z.object({
        operation: z.literal('studyRecord'), userId: z.literal(userId), requestId: z.literal(requestId), action: z.literal(event.action),
      }).strict().safeParse(reply);
      return parsed.success ? ok({ ok: true as const, action: event.action }) : rejected(reply);
    },
  };
}
