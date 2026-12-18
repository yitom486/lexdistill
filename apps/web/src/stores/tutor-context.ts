import type { LearnerProfile } from '@lexdistill/protocol';

/** Tutor 上下文契约（独立模块，避免 store 反向依赖 UI 组件）。 */
export interface AiTutorContext {
  id?: string | undefined;
  questionType?: string | undefined;
  prompt?: string | undefined;
  options?: { key: string; text: string }[] | undefined;
  chunks?: string[] | undefined;
  passage?: string | undefined;
  questionText: string;
  userAnswer?: string | undefined;
  correctAnswer: string;
  skillTag: string;
  explanation: string;
}

/** 缺少归属的旧版快照只保留，不用于自动发起讲解。 */
export interface TutorSnapshot extends AiTutorContext {
  tab?: string;
  scope?: { userId: string; language: LearnerProfile['targetLanguage'] };
}

export function matchesTutorScope(ctx: TutorSnapshot, profile: LearnerProfile) {
  return ctx.scope?.userId === profile.userId && ctx.scope.language === profile.targetLanguage
    && [ctx.id, ctx.questionType, ctx.prompt, ctx.passage, ctx.tab].every(value => value === undefined || typeof value === 'string')
    && (ctx.options === undefined || (Array.isArray(ctx.options) && ctx.options.every(o => typeof o?.key === 'string' && typeof o.text === 'string')))
    && (ctx.chunks === undefined || (Array.isArray(ctx.chunks) && ctx.chunks.every(chunk => typeof chunk === 'string')))
    && typeof ctx.questionText === 'string' && ctx.questionText.trim().length > 0
    && typeof ctx.skillTag === 'string' && typeof ctx.correctAnswer === 'string'
    && typeof ctx.explanation === 'string' && (ctx.userAnswer === undefined || typeof ctx.userAnswer === 'string');
}
