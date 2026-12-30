import type { TargetLanguage } from './types.js';

import { DAILY_PLAN_STEP_KINDS, DailyPlanReceiptSchema } from '@lexdistill/protocol';
import { unitsForTrack } from './course-units.js';

export { DAILY_PLAN_STEP_KINDS };

export const DesktopDailyPlanSchema = DailyPlanReceiptSchema.refine(({ steps, language }) =>
  steps.every(s => !s.courseUnitId || (s.progressText && unitsForTrack(language).some(u => u.id === s.courseUnitId)))
);

export type DailyPlanStepKind = (typeof DAILY_PLAN_STEP_KINDS)[number];

export type DailyPlanNavigateTarget =
  | 'CARDS'
  | 'QUIZ'
  | 'READING'
  | 'MISTAKES'
  | 'PRACTICE_PLAN'
  | 'KANA'
  | 'HANGUL'
  | 'TEXTBOOK'
  | 'RADAR';

/** 持久化模板：不含 live `done`，当日顺序稳定 */
export interface DailyPlanStepTemplate {
  id: string;
  kind: DailyPlanStepKind;
  title: string;
  summary: string;
  navigateTo: DailyPlanNavigateTarget;
  skillId?: string | undefined;
  skillName?: string | undefined;
  targetCount?: number | undefined;
  /** 路线单元以自己的掌握证据计进度，不复用每日活动总数。 */
  courseUnitId?: string | undefined;
  /** 带路映射步：关联带路 stage id（进度走当日带路计数，而非通用打卡口径）。 */
  trailStageId?: string | undefined;
}

export interface DailyPlanStep extends DailyPlanStepTemplate {
  done: boolean;
  currentCount: number;
  progressText?: string | undefined;
}

export interface DailyStudyPlan {
  /** Presentation priority only. It never grants mastery or alters frozen step order. */
  focus?: { kind: 'conversation' } | { kind: 'step'; stepId: string };
  warmup?: import('@lexdistill/protocol').DailyWarmup;
  id: string;
  userId: string;
  language: TargetLanguage;
  planDate: string;
  steps: DailyPlanStep[];
  completedCount: number;
  totalCount: number;
  createdAt: string;
}
