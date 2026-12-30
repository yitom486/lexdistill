import type { LearnerLevel } from '@lexdistill/protocol';

export const LEVEL_ORDER: LearnerLevel[] = ['NOVICE', 'BEGINNER', 'INTERMEDIATE', 'ADVANCED'];

export const LEVEL_LABELS: Record<LearnerLevel, string> = {
  NOVICE: '入门',
  BEGINNER: '初级',
  INTERMEDIATE: '中级',
  ADVANCED: '高级',
};

/** 现有测评初始规则；不是标准化语言能力认证。 */
export const LEVEL_THRESHOLDS = { examPass: 0.8, examAlphabetQuestions: 15, examVocabQuestions: 20 } as const;
