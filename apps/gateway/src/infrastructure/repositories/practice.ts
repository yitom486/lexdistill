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
import type { RepoDeps } from '../persistence/repo-context.js';

export function createPracticeRepository(deps: RepoDeps) {
  const bankDeps = { ...deps, bank: new SqliteQuestionGenerationRepository(deps.sqlite) };
  return {
    getQuestions: getQuestions.bind(undefined, deps),
    saveQuestion: saveQuestion.bind(undefined, deps),
    saveQuestions: saveQuestions.bind(undefined, deps),
    submitObjectiveAnswer: submitObjectiveAnswer.bind(undefined, deps),
    submitBankObjectiveAnswer: submitBankObjectiveAnswer.bind(undefined, bankDeps),
    submitBankSubjectiveAnswer: submitBankSubjectiveAnswer.bind(undefined, bankDeps),
    readBankGradingContext: readBankGradingContext.bind(undefined, bankDeps),
    settleBankSubjectiveGrade: settleBankSubjectiveGrade.bind(undefined, bankDeps),
    collectPracticeQuestions: collectPracticeQuestions.bind(undefined, deps),
    listPracticeCollections: listPracticeCollections.bind(undefined, deps),
    listPracticeItems: listPracticeItems.bind(undefined, deps),
    convertPracticeItemsToCards: convertPracticeItemsToCards.bind(undefined, deps),
  };
}
