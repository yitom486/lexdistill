import { MASTERED_STABILITY_DAYS } from '@lexdistill/learner-core';
import type { RepoDeps } from '../persistence/repo-context.js';
import {
  collectGlobalVocabulary,
  listVocabulary,
  resolveTextbookWord,
  getVocabularyEntry,
  saveVocabularyLearning,
  getVocabularyMasteryByJlpt,
  type SaveVocabularyLearningInput,
} from '@lexdistill/storage-sqlite';
import type { VocabularyScope } from '@lexdistill/protocol';

import { runCommand } from './command.js';

export function createVocabularyRepository(deps: RepoDeps) {
  return {
    listVocabulary(userId: string, language: string, scope: VocabularyScope = {}) {
      return runCommand(() => listVocabulary(deps.db, userId, language, scope), '词汇库读取失败，请重试');
    },
    resolveTextbookWord(userId: string, rowId: string) {
      return runCommand(() => resolveTextbookWord(deps.db, userId, rowId), '教材词汇读取失败，请重试');
    },
    getVocabularyById(userId: string, language: string, vocabularyId: string) {
      return runCommand(
        () => getVocabularyEntry(deps.db, userId, language, vocabularyId),
        '词汇读取失败，请重试'
      );
    },
    getVocabularyMasteryByJlpt(userId: string, language: string) {
      return runCommand(
        () => getVocabularyMasteryByJlpt(deps.db, userId, language, MASTERED_STABILITY_DAYS),
        '词汇掌握统计读取失败，请重试'
      );
    },
    saveVocabularyLearning(userId: string, input: Omit<SaveVocabularyLearningInput, 'userId'>) {
      return runCommand(
        () => saveVocabularyLearning(deps.db, { ...input, userId }),
        '词汇讲解保存失败，请重试'
      );
    },
    collectGlobalVocabulary(userId: string, vocabularyId: string, scope: VocabularyScope = {}) {
      return runCommand(
        () => collectGlobalVocabulary(deps.db, userId, vocabularyId, scope),
        '词汇加入复习失败，请重试'
      );
    },
  };
}

export type VocabularyRepository = ReturnType<typeof createVocabularyRepository>;
