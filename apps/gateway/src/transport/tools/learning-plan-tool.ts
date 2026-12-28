import { z } from 'zod';
import {
  type ToolDefinition,
  type ToolExecutionContext,
  ToolPermissions,
  ToolLocations,
} from '@lexdistill/tool-core';
import { ok, err, type Result, BusinessError } from '@lexdistill/shared';
import type { LearnerRepository } from '@lexdistill/learner-core';
import type { PracticeBlockSpec } from '@lexdistill/protocol';
import { PracticeBlockSpecSchema } from '@lexdistill/protocol';
import { practiceGuidance } from '../../modules/library/study-review.js';
import type { StudyTurns } from '../../modules/library/application/study-turns.js';
import { topicMemory } from '../../modules/learning-progress/application/topic-memory.js';
import { nextStudy, type StudyCoachRepository } from '../../modules/learning-progress/application/next-study.js';
import { proposeForTrack, type PracticeProposal } from '../../modules/practice/application/practice-proposal.js';

export const LearningPlanInputSchema = z.object({
  action: z.enum([
    'next',
    'get',
    // P5：模板与运行只读查询（AI 只读层）
    'list_templates',
    'get_template',
    'preview_template',
    'get_today_run',
    // P5-PhaseD：AI 计划建议（只建议，不保存；apply 走 UI HTTP 令牌确认）
    'propose',
  ]),
  prepare: z.boolean().optional().describe('Only for next when the learner wants an exercise now. Find a new local example without issuing it.'),
  date: z.string().optional(),
  // list_templates / propose
  language: z.enum(['en', 'ja', 'ko']).optional(),
  includeDisabled: z.boolean().optional(),
  // get_template
  templateId: z.string().optional(),
  // preview_template
  blocks: z.array(PracticeBlockSpecSchema).optional(),
});

export type LearningPlanInput = z.infer<typeof LearningPlanInputSchema>;

export interface LearningPlanPreview {
  totalQuestions: number;
  aiGradingCount: number;
  estimatedMinutes: number;
  blocks: PracticeBlockSpec[];
}

/**
 * 当日学习计划：按已保存的顺序预览，不写回步骤。
 * 完成态优先由打卡/FSRS/错题实时叠加；complete_step 用于无法自动计量的步骤。
 *
 * P5 扩展：list_templates / get_template / preview_template / get_today_run 为 AI 只读层，
 * 让 Agent 理解用户当前计划与剩余任务；模板保存/删除仍走 HTTP Mutation（不在此工具）。
 */
export class LearningPlanTool implements ToolDefinition<LearningPlanInput, unknown> {
  public readonly name = 'learning.plan';
  public readonly description =
    'next 根据当前语种的练习证据和今日进度推荐下一步，立即出题可加 prepare=true 查新例句，主聊可查跨专题摘要 topicMemory，附本会话到期项与未来七天的复习展望 outlook。get 预览计划。也可查询练习模板和运行或生成建议。';
  public readonly location = ToolLocations.SERVER;
  public readonly permission = ToolPermissions.READ;
  public readonly schema = LearningPlanInputSchema;

  constructor(private readonly learnerRepo: LearnerRepository & Partial<StudyCoachRepository>,
    private readonly study?: StudyTurns) {}

  public async execute(
    input: LearningPlanInput,
    context: ToolExecutionContext
  ): Promise<Result<unknown, BusinessError>> {
    switch (input.action) {
      case 'next': {
        const current = this.study?.capture(context);
        this.study?.hold(context);
        const base = await nextStudy(this.learnerRepo, context.userId, input.language);
        if (current && !current()) return err(new BusinessError('E_CLOZE_SCOPE', '本轮学习计划查询已结束。', 'LEARNER_STATE'));
        if (!base.ok) return base;
        const planning = await this.study?.planning(context, base.value.language);
        if (current && !current()) return err(new BusinessError('E_CLOZE_SCOPE', '本轮学习计划查询已结束。', 'LEARNER_STATE'));
        if (!planning) return base;
        const { outlook, activity } = planning;
        if (outlook && 'pending' in outlook) {
          if ('daily' in base.value) return base;
          return ok({ ...base.value, next: 'resume_cloze',
            guidance: '先等当前题作答，不提前公布答案。用户明确要换题时再换。' });
        }
        let memory;
        if (activity) {
          const { userId } = context;
          const { language } = base.value;
          const reader = this.learnerRepo.studyBridge?.(userId);
          const groups = reader ? await reader.topics(userId, language)
            : ok(this.learnerRepo.topicGroups?.(userId, language) ?? new Map());
          if (current && !current()) return err(new BusinessError('E_CLOZE_SCOPE', '本轮学习计划查询已结束。', 'LEARNER_STATE'));
          if (!groups.ok) return groups;
          memory = topicMemory(activity, groups.value);
        }
        const advice = { ...base.value, ...(outlook && { outlook }), ...(memory && { topicMemory: memory }) };
        if ('daily' in base.value || base.value.next === 'review_mistakes' || base.value.next === 'review_cards') {
          return ok(advice);
        }
        const result = input.prepare ? await planning.prepare(base.value.observed.map(skill => skill.name)) : undefined;
        if (result && !result.ok) return result;
        const prepared = result?.value;
        const plan = { ...advice, ...(prepared && { prepared }) };
        const followUp = outlook?.due[prepared?.kind === 'review' ? prepared.skipped : 0];
        if (!followUp) return ok(plan);
        const source = prepared?.kind === 'review' ? '用 prepared 的原句出题。'
          : prepared?.kind === 'unavailable' ? prepared.guidance : '检索同一目标的新原句。';
        return ok({ ...plan, next: 'review_cloze', followUp,
          guidance: practiceGuidance(followUp) + source + '遵循指定题型。只发 content 和出处，选项外不要泄露答案。' });
      }
      case 'get': {
        const bridge = this.learnerRepo.studyBridge?.(context.userId);
        return bridge ? bridge.preview(context.userId, input.date, input.language)
          : this.learnerRepo.getOrCreateDailyStudyPlan(context.userId, input.date, input.language, { preview: true });
      }
      case 'list_templates': {
        const reader = this.learnerRepo.studyBridge?.(context.userId);
        return reader ? reader.templates(context.userId, input.language, input.includeDisabled)
          : this.learnerRepo.listPracticePlanTemplates(context.userId, {
              language: input.language, includeDisabled: input.includeDisabled,
            });
      }
      case 'get_template': {
        if (!input.templateId) {
          return err(new BusinessError('E_INVALID_INPUT', 'get_template 需要 templateId', 'VALIDATION'));
        }
        const reader = this.learnerRepo.studyBridge?.(context.userId);
        return reader ? reader.template(context.userId, input.templateId)
          : this.learnerRepo.getPracticePlanTemplate(context.userId, input.templateId);
      }
      case 'preview_template':
        return this.previewTemplate(input);
      case 'get_today_run': {
        const bridge = this.learnerRepo.studyBridge?.(context.userId);
        return bridge ? bridge.runs(context.userId, input.language)
          : this.learnerRepo.listPracticePlanRuns(context.userId, { status: 'IN_PROGRESS', language: input.language });
      }
      case 'propose':
        return proposeForTrack(this.learnerRepo, context.userId, input.language);
      default:
        return err(new BusinessError('E_INVALID_INPUT', `未知 action: ${input.action as string}`, 'VALIDATION'));
    }
  }

  private previewTemplate(input: LearningPlanInput): Result<LearningPlanPreview, BusinessError> {
    if (!input.blocks || input.blocks.length === 0) {
      return err(new BusinessError('E_INVALID_INPUT', 'preview_template 需要 blocks', 'VALIDATION'));
    }
    const blocks = input.blocks as PracticeBlockSpec[];
    let totalQuestions = 0;
    let aiGradingCount = 0;
    let estimatedMinutes = 0;
    for (const b of blocks) {
      totalQuestions += b.count;
      if (b.gradingMode === 'AI_IMMEDIATE' || b.gradingMode === 'AI_BATCH') {
        aiGradingCount += b.count;
      }
      // 粗估：客观题 0.5 分钟/题，主观题 2 分钟/题
      const per =
        b.kind === 'TRANSLATION' || b.kind === 'WRITING' ? 2 : b.kind === 'READING' ? 1.5 : 0.5;
      estimatedMinutes += b.count * per;
    }
    return ok({
      totalQuestions,
      aiGradingCount,
      estimatedMinutes: Math.max(1, Math.round(estimatedMinutes)),
      blocks,
    });
  }
}

export class CompletePlanStepTool {
  readonly name = 'learning.complete_step';
  readonly location = ToolLocations.SERVER;
  readonly permission = ToolPermissions.WRITE;
  readonly description = '确认学习者已完成指定计划步骤，必须使用计划中的真实步骤 ID。';
  readonly schema = z.object({
    stepId: z.string().trim().min(1), date: z.string().optional(), language: z.enum(['en', 'ja', 'ko']).optional(),
  }).strict();

  constructor(private readonly repo: LearnerRepository & Partial<StudyCoachRepository>) {}

  execute(input: z.infer<typeof this.schema>, context: ToolExecutionContext) {
    const bridge = this.repo.studyBridge?.(context.userId);
    return bridge ? bridge.complete(context.userId, input.stepId, input.date, input.language)
      : this.repo.completeDailyPlanStep(context.userId, input.stepId, input.date, input.language);
  }
}
