import type { MistakeEntry } from '@lexdistill/learner-core';
import type { GeneratedQuestion, QuizGradingResult, TargetLanguageCode } from '@lexdistill/protocol';
import type { BusinessError, Result } from '@lexdistill/shared';

export type CoachEvent =
  | { action: 'record_mistake'; question: GeneratedQuestion; grading: QuizGradingResult; userAnswer: string }
  | { action: 'upsert_skill'; skillId: string; skillName?: string | undefined; isCorrect: boolean }
  | { action: 'record_quiz_attempt'; questionId: string; testedSkillId: string; userAnswer: string; score: number; isCorrect: boolean };

export interface CoachRecords {
  mistakes(userId: string, language?: TargetLanguageCode, resolved?: boolean, limit?: number): Promise<Result<MistakeEntry[], BusinessError>>;
  resolve(userId: string, mistakeId: string): Promise<Result<{ mistakeId: string; resolved: boolean }, BusinessError>>;
  record(userId: string, requestId: string, event: CoachEvent): Promise<Result<{ ok: true; action: string }, BusinessError>>;
}
