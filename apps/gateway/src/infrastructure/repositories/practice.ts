import { submitObjectiveAnswer } from '../../modules/practice/persistence/objective-answer.js';
import { submitBankObjectiveAnswer } from '../../modules/practice/persistence/bank-answer.js';
import { submitBankSubjectiveAnswer } from '../../modules/practice/persistence/bank-subjective-answer.js';
import {
  readBankGradingContext,
  settleBankSubjectiveGrade,
} from '../../modules/practice/persistence/bank-grade.js';
import { SqliteQuestionGenerationRepository } from '@lexdistill/storage-sqlite';
import { getQuestions, saveQuestion, saveQuestions } from '../../modules/practice/persistence/questions.js';
import {
  collectPracticeQuestions,
  listPracticeCollections,
  listPracticeItems,
  convertPracticeItemsToCards,
} from '../../modules/practice/persistence/practice.js';
import type { BankGradeSubmit } from '@lexdistill/protocol';
import { BusinessError, err } from '@lexdistill/shared';
import type { DesktopStudy } from '../desktop-study-plan.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createPracticeRepository(
  deps: RepoDeps,
  grading: (userId: string) => DesktopStudy['grading'] | undefined
) {
  const bankDeps = { ...deps, bank: new SqliteQuestionGenerationRepository(deps.sqlite) };
  return {
    getQuestions: getQuestions.bind(undefined, deps),
    saveQuestion: saveQuestion.bind(undefined, deps),
    saveQuestions: saveQuestions.bind(undefined, deps),
    submitObjectiveAnswer: submitObjectiveAnswer.bind(undefined, deps),
    submitBankObjectiveAnswer: submitBankObjectiveAnswer.bind(undefined, bankDeps),
    submitBankSubjectiveAnswer: submitBankSubjectiveAnswer.bind(undefined, bankDeps),
    async readBankGradingContext(userId: string, input: BankGradeSubmit) {
      const bridge = grading(userId);
      if (bridge) return bridge.read(input);
      return { ...readBankGradingContext(bankDeps, userId, input), revision: null };
    },
    async settleBankSubjectiveGrade(
      userId: string,
      input: BankGradeSubmit,
      outcome: Parameters<typeof settleBankSubjectiveGrade>[3],
      revision: string | null = null
    ) {
      const bridge = grading(userId);
      if (bridge && revision) return bridge.settle(input, outcome, revision);
      if (bridge || revision !== null)
        return err(new BusinessError('E_SETTLE_BANK_GRADE', '批改环境已变化，请重新核对。', 'DATABASE'));
      return settleBankSubjectiveGrade(bankDeps, userId, input, outcome);
    },
    collectPracticeQuestions: collectPracticeQuestions.bind(undefined, deps),
    listPracticeCollections: listPracticeCollections.bind(undefined, deps),
    listPracticeItems: listPracticeItems.bind(undefined, deps),
    convertPracticeItemsToCards: convertPracticeItemsToCards.bind(undefined, deps),
  };
}
