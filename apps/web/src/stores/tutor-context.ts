import type { LearnerProfile } from '@lexdistill/protocol';

/** Tutor 上下文契约（独立模块，避免 store 反向依赖 UI 组件）。 */
export interface AiTutorContext {
  questionText: string;
  userAnswer?: string | undefined;
  correctAnswer: string;
  skillTag: string;
  explanation: string;
}

/** 缺少归属的旧版快照只保留，不用于自动发起讲解。 */
export interface TutorSnapshot extends AiTutorContext {
  scope?: { userId: string; language: LearnerProfile['targetLanguage'] };
}

export function matchesTutorScope(ctx: TutorSnapshot, profile: LearnerProfile) {
  return ctx.scope?.userId === profile.userId && ctx.scope.language === profile.targetLanguage
    && typeof ctx.questionText === 'string' && ctx.questionText.trim().length > 0
    && typeof ctx.skillTag === 'string' && typeof ctx.correctAnswer === 'string'
    && typeof ctx.explanation === 'string' && (ctx.userAnswer === undefined || typeof ctx.userAnswer === 'string');
}
