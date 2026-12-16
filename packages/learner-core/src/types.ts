import type { JlptLevel, LearnerLevel, LearnerProfile, StudyGoal, TargetLanguageCode } from '@lexdistill/protocol';

export type { JlptLevel, LearnerLevel, LearnerProfile, StudyGoal };
export type TargetLanguage = TargetLanguageCode;

export type SkillDimension =
  | 'VOCABULARY'
  | 'GRAMMAR'
  | 'LISTENING'
  | 'NUANCE_PRAGMATIC'
  | 'READING';

export type SkillStatus = 'STRENGTH' | 'NORMAL' | 'WEAKNESS';

export interface SkillMetric {
  id: string;                      // 如 'jp.particle.ni_vs_de'
  dimension: SkillDimension;
  name: string;                    // 如 '助词「に」与「对」的场所功能区分'
  proficiency: number;             // 0.00 ~ 1.00
  totalAttempts: number;
  correctAttempts: number;
  consecutiveErrors: number;
  status: SkillStatus;
  lastPracticedAt?: string | undefined;
}

export interface DailyTaskProgress {
  userId: string;
  activityDate: string;            // 'YYYY-MM-DD'
  /** 当前打卡所属目标语种轨道 */
  language: TargetLanguage;
  quizzesCount: number;
  dailyGoalQuizzes: number;
  cardsReviewedCount: number;
  dailyGoalCards: number;
  listeningMinutes: number;
  mistakesResolvedCount: number;
  /** 当日完成的阅读篇目数（与 quizzesCount 分离，避免精读把自适应做题步骤一并勾掉） */
  readingCount: number;
  isGoalCompleted: boolean;
  streakDays: number;
  intensityLevel: number;          // 0~4
  isOvertimeBurst: boolean;        // 用户状态极佳超额连刷
  completedAt: string | null;
}

export interface LearnerProfileSnapshot {
  userId: string;
  profile?: LearnerProfile | undefined;
  targetLanguage: TargetLanguage;
  overallLevel: string;
  strengths: SkillMetric[];
  weaknesses: SkillMetric[];
  allMetrics: SkillMetric[];
  dailyTask?: DailyTaskProgress | undefined;
  updatedAt: string;
}
