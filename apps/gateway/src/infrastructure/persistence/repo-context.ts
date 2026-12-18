import type { TargetLanguageCode } from '@lexdistill/protocol';
import type { Database } from 'bun:sqlite';
import type { LearnerRepository } from '@lexdistill/learner-core';
import type { DrizzleDb } from '@lexdistill/storage-sqlite';

type PracticeTransaction = Pick<
  LearnerRepository,
  | 'recordQuizAttempt'
  | 'getProfileSnapshot'
  | 'saveSkillMetric'
  | 'saveMistake'
  | 'getPracticePlanRun'
  | 'listPracticeItemAttempts'
  | 'getPracticeRunItems'
>;

/** Persistence can call only these cross-domain operations on the shared connection. */
export interface RepoDeps {
  db: DrizzleDb;
  sqlite: Database;
  repo: Required<
    Pick<
      LearnerRepository,
      | 'getCourseRoute'
      | 'getDailyTaskProgress'
      | 'getDueCards'
      | 'getLearnerProfile'
      | 'getMistakes'
      | 'getProfileSnapshot'
      | 'getTextbookFocus'
      | 'recordDailyActivity'
      | 'saveCard'
      | 'saveSkillMetric'
    >
  > & {
    writingReceipts: {
      forHistory(
        userId: string,
        language: TargetLanguageCode
      ): Array<{
        requestId: string;
        day: string;
        skillId: string;
        writing: { score: number; modelId: string; rubricVersion: string };
      }>;
    };
    withTransaction<T>(fn: (repo: PracticeTransaction) => Promise<T>): Promise<T>;
  };
}
