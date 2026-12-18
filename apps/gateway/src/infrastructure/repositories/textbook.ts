import type { PrintedKey } from '@lexdistill/document-model';
import type { PrintedRef, ExerciseGrade, SubmitTextbookExercise } from '@lexdistill/protocol';
import {
  readPrintedContext,
  confirmPrintedKey,
  prepareTextbookAttempt,
  getTextbookAttempt,
  claimTextbookGrade,
  settleTextbookGrade,
  textbookExerciseHistory,
} from '@lexdistill/storage-sqlite';
import type { TextbookGradeAudit } from '@lexdistill/learner-core';
import type { RepoDeps } from '../persistence/repo-context.js';

import { runCommand } from './command.js';

export function createTextbookRepository(deps: RepoDeps) {
  return {
    readPrintedContext(userId: string, ref: PrintedRef) {
      return runCommand(() => readPrintedContext(deps.db, userId, ref));
    },
    confirmPrintedKey(userId: string, ref: PrintedRef, basis: string, key: PrintedKey) {
      return runCommand(() => confirmPrintedKey(deps.db, userId, ref, basis, key));
    },
    prepareTextbookAttempt(userId: string, input: SubmitTextbookExercise) {
      return runCommand(() => prepareTextbookAttempt(deps.db, userId, input));
    },
    getTextbookAttempt(userId: string, id: string) {
      return runCommand(() => getTextbookAttempt(deps.db, userId, id));
    },
    claimTextbookGrade(userId: string, id: string, gradingRunId: string) {
      return runCommand(() => claimTextbookGrade(deps.db, userId, id, gradingRunId));
    },
    settleTextbookGrade(
      userId: string,
      id: string,
      audit: TextbookGradeAudit | undefined,
      grade: ExerciseGrade | undefined,
      errorCode?: string
    ) {
      return runCommand(() => settleTextbookGrade(deps.db, userId, id, audit, grade, errorCode));
    },
    textbookExerciseHistory(userId: string, documentId: string, chapterId: string) {
      return runCommand(() => textbookExerciseHistory(deps.db, userId, documentId, chapterId));
    },
  };
}
