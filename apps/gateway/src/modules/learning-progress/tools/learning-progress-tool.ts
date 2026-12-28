import type { StudyCoachRepository } from '../application/next-study.js';
import { toolRequestId } from '../../../infrastructure/tool-request.js';
import { z } from 'zod';
import {
  type ToolDefinition,
  type ToolExecutionContext,
  ToolPermissions,
  ToolLocations,
} from '@lexdistill/tool-core';
import {
  ok,
  err,
  type Result,
  BusinessError,
  extractErrorText,
  inferLanguageFromSkillId,
  isOk,
} from '@lexdistill/shared';
import { recordSkillAttempt } from '@lexdistill/learning';
import type { LearnerRepository } from '@lexdistill/learner-core';
import { createMistakeEntry } from '@lexdistill/learner-core';
import { GeneratedQuestionSchema, QuizGradingResultSchema } from '@lexdistill/protocol';

export const LearningProgressInputSchema = z.object({
  action: z.enum([
    'record_mistake',
    'upsert_skill',
    'record_quiz_attempt',
  ]),
  skillId: z.string().optional(),
  skillName: z.string().optional(),
  questionId: z.string().optional(),
  userAnswer: z.string().optional(),
  isCorrect: z.boolean().optional(),
  score: z.number().finite().optional(),
  testedSkillId: z.string().optional(),
  question: GeneratedQuestionSchema.optional(),
  grading: QuizGradingResultSchema.optional(),
}).strict();

export type LearningProgressInput = z.input<typeof LearningProgressInputSchema>;

export class LearningProgressTool
  implements ToolDefinition<LearningProgressInput, { ok: true; action: string }>
{
  public readonly name = 'learning.progress';
  public readonly description =
    '记录错题（question、grading、userAnswer）、技能练习（skillId、isCorrect，熟练度由系统计算）或答题（questionId、userAnswer、score、testedSkillId、isCorrect）。';
  public readonly location = ToolLocations.SERVER;
  public readonly permission = ToolPermissions.WRITE;
  public readonly schema = LearningProgressInputSchema;

  constructor(private readonly learnerRepo: LearnerRepository & Partial<StudyCoachRepository>) {}

  public async execute(
    input: LearningProgressInput,
    context: ToolExecutionContext
  ): Promise<Result<{ ok: true; action: string }, BusinessError>> {
    try {
      if (context.signal?.aborted) return err(new BusinessError('E_TOOL_REVOKED', '当前学习回合已结束。', 'VALIDATION', false));
      const bridge = this.learnerRepo.studyBridge?.(context.userId);
      switch (input.action) {
        case 'record_quiz_attempt': {
          if (!input.questionId?.trim() || !input.testedSkillId?.trim() || input.score === undefined ||
              input.userAnswer === undefined || input.isCorrect === undefined) {
            return err(new BusinessError('E_INVALID_INPUT', '需要真实题号、作答、分数、正误及技能。', 'VALIDATION'));
          }
          if (bridge) return bridge.record(context.userId, toolRequestId(context), {
            action: input.action, questionId: input.questionId, testedSkillId: input.testedSkillId,
            userAnswer: input.userAnswer, score: input.score, isCorrect: input.isCorrect,
          });
          const written = await this.learnerRepo.recordQuizAttempt({
            id: `att_${crypto.randomUUID()}`,
            userId: context.userId,
            questionId: input.questionId,
            userAnswer: input.userAnswer,
            isCorrect: input.isCorrect,
            score: input.score,
            timeSpentMs: 0,
            testedSkillId: input.testedSkillId,
            createdAt: new Date().toISOString(),
          });
          if (!written.ok) return written;
          return ok({ ok: true, action: input.action });
        }
        case 'record_mistake': {
          const question = GeneratedQuestionSchema.safeParse(input.question);
          const grading = QuizGradingResultSchema.safeParse(input.grading);
          if (!question.success || !grading.success || input.userAnswer === undefined) {
            return err(new BusinessError('E_INVALID_INPUT', '录入错题需要完整题目、作答与评分。', 'VALIDATION'));
          }
          if (bridge) return bridge.record(context.userId, toolRequestId(context), {
            action: input.action, question: question.data, grading: grading.data, userAnswer: input.userAnswer,
          });
          const mistake = createMistakeEntry(context.userId, question.data, input.userAnswer, grading.data);
          const res = await this.learnerRepo.saveMistake(mistake);
          if (!isOk(res)) return res;
          return ok({ ok: true, action: input.action });
        }
        case 'upsert_skill': {
          const { skillId, isCorrect } = input;
          if (!skillId?.trim() || isCorrect === undefined) {
            return err(new BusinessError('E_INVALID_INPUT', '需要 skillId 和 isCorrect', 'VALIDATION'));
          }
          if (bridge) return bridge.record(context.userId, toolRequestId(context), {
            action: input.action, skillId, skillName: input.skillName, isCorrect,
          });
          const profile = await this.learnerRepo.getProfileSnapshot(context.userId, inferLanguageFromSkillId(skillId));
          if (!profile.ok) return profile;
          const previous = profile.value.allMetrics.find(metric => metric.id === skillId);
          const next = recordSkillAttempt(previous ?? {
            id: skillId, name: input.skillName || skillId, dimension: 'GRAMMAR',
            proficiency: 0, totalAttempts: 0, correctAttempts: 0, consecutiveErrors: 0, status: 'NORMAL',
          }, isCorrect);
          const res = await this.learnerRepo.saveSkillMetric(context.userId, next);
          if (!isOk(res)) return res;
          return ok({ ok: true, action: input.action });
        }
        default:
          return err(
            new BusinessError('E_INVALID_INPUT', `未知 progress action`, 'VALIDATION')
          );
      }
    } catch (e) {
      return err(
        new BusinessError(
          'E_TOOL_EXECUTION',
          `学情写入失败: ${extractErrorText(e) || '未知错误'}`,
          'TOOL_EXECUTION'
        )
      );
    }
  }
}
