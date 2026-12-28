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

import type { NativeDictionary } from '../desktop-dictionary.js';
import { desktopOwner } from '../desktop-owner.js';
import { runCommand } from './command.js';

export function createVocabularyRepository(deps: RepoDeps, native: () => NativeDictionary | undefined) {
  const forUser = (id: string) => id === desktopOwner ? native() : undefined;
  return {
    listVocabulary(userId: string, language: string, scope: VocabularyScope = {}) {
      const bridge = forUser(userId);
      if (bridge) return bridge.vocabulary(language, scope);
      return runCommand(() => listVocabulary(deps.db, userId, language, scope), '词汇库读取失败，请重试');
    },
    resolveTextbookWord(userId: string, rowId: string) {
      const bridge = forUser(userId);
      if (bridge) return bridge.resolveTextbookWord(userId, rowId);
      return runCommand(() => resolveTextbookWord(deps.db, userId, rowId), '教材词汇读取失败，请重试');
    },
    getVocabularyById(userId: string, language: string, vocabularyId: string) {
      const bridge = forUser(userId);
      if (bridge) return bridge.getVocabularyById(userId, language, vocabularyId);
      return runCommand(
        () => getVocabularyEntry(deps.db, userId, language, vocabularyId),
        '词汇读取失败，请重试'
      );
    },
    getVocabularyMasteryByJlpt(userId: string, language: string) {
      const bridge = forUser(userId);
      if (bridge) return bridge.getVocabularyMasteryByJlpt(userId, language);
      return runCommand(
        () => getVocabularyMasteryByJlpt(deps.db, userId, language, MASTERED_STABILITY_DAYS),
        '词汇掌握统计读取失败，请重试'
      );
    },
    saveVocabularyLearning(userId: string, input: Omit<SaveVocabularyLearningInput, 'userId'>) {
      const bridge = forUser(userId);
      if (bridge) return bridge.saveVocabularyLearning(userId, input);
      return runCommand(
        () => saveVocabularyLearning(deps.db, { ...input, userId }),
        '词汇讲解保存失败，请重试'
      );
    },
    collectGlobalVocabulary(userId: string, vocabularyId: string, scope: VocabularyScope = {}) {
      const bridge = forUser(userId);
      if (bridge) return bridge.collectVocabulary(vocabularyId, scope);
      return runCommand(
        () => collectGlobalVocabulary(deps.db, userId, vocabularyId, scope),
        '词汇加入复习失败，请重试'
      );
    },
  };
}

export type VocabularyRepository = ReturnType<typeof createVocabularyRepository>;
