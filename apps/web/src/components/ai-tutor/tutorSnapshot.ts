import type { ContextSnapshot } from '../../lib/tutor-context.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../../learning/learning-shell.js';
import type { AiTutorContext } from '../../stores/tutor-context.js';

export function normalizeTutorLanguage(lang: string): TrackLanguage {
  return normalizeTrackLanguage(lang);
}

/** 题目导师客户端快照：题目归属 + 当前轨道（等级画像暂停上送，固定 UNKNOWN）。 */
export function buildTutorClientSnapshot(
  ctx: AiTutorContext,
  activeTab: string,
  profile: { targetLanguage: string; overallLevel?: string }
): Partial<ContextSnapshot> {
  return {
    targetLanguage: normalizeTutorLanguage(profile.targetLanguage),
    learnerLevel: 'UNKNOWN',
    locale: 'zh-CN',
    ui: {
      activeTab,
      openTutor: true,
    },
    focus: {
      kind: 'QUESTION',
      surface: ctx.questionText,
      id: ctx.id,
      questionType: ctx.questionType ?? ctx.skillTag,
      prompt: ctx.prompt,
      options: ctx.options,
      chunks: ctx.chunks,
      passage: ctx.passage,
      correctAnswer: ctx.correctAnswer,
      userAnswer: ctx.userAnswer,
      explanation: ctx.explanation,
      skillTag: ctx.skillTag,
    },
    userIntentHint: 'EXPLAIN',
  };
}
