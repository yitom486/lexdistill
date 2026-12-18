import { isOk, type Result, BusinessError } from '@lexdistill/shared';
import type { HangulScriptType } from '@lexdistill/protocol';
import { maybeEvaluateLevel } from '../../modules/learning-progress/persistence/level.js';
import { listLessons, completeLesson, getTextbookFocus, getCourseRoute } from '@lexdistill/storage-sqlite';
import {
  getCurriculumKana,
  getAdaptiveKanaQueue,
  getCurriculumHangul,
  listContentTemplates,
  listReadingSets,
  saveReadingSet,
} from '../../modules/curriculum/persistence/curriculum-content.js';
import {
  recordKanaPractice,
  recordHangulPractice,
} from '../../modules/learning-progress/persistence/learning-records.js';
import {
  recordReadingReview,
  recordReadingPractice,
} from '../../modules/learning-progress/persistence/reading-practice.js';
import { getBeginnerTrail } from '../../modules/learning-progress/persistence/trail.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createCurriculumRepository(deps: RepoDeps) {
  return {
    listLessons: listLessons.bind(undefined, deps),
    completeLesson: completeLesson.bind(undefined, deps),
    getTextbookFocus: getTextbookFocus.bind(undefined, deps),
    getCourseRoute: getCourseRoute.bind(undefined, deps),
    getCurriculumKana: getCurriculumKana.bind(undefined, deps),
    getAdaptiveKanaQueue: getAdaptiveKanaQueue.bind(undefined, deps),
    getCurriculumHangul: getCurriculumHangul.bind(undefined, deps),
    async recordHangulPractice(
      userId: string,
      hangulId: string,
      isCorrect: boolean,
      scriptType: HangulScriptType = 'CONSONANT'
    ): Promise<Result<{ proficiency: number }, BusinessError>> {
      const res = await recordHangulPractice(deps, userId, hangulId, isCorrect, scriptType);
      if (isOk(res)) {
        await maybeEvaluateLevel(deps, userId, 'ko');
      }
      return res;
    },
    listContentTemplates: listContentTemplates.bind(undefined, deps),
    async recordKanaPractice(
      userId: string,
      kanaId: string,
      isCorrect: boolean,
      scriptType: 'HIRAGANA' | 'KATAKANA' | 'ROMAJI' = 'HIRAGANA'
    ): Promise<Result<{ proficiency: number }, BusinessError>> {
      const res = await recordKanaPractice(deps, userId, kanaId, isCorrect, scriptType);
      if (isOk(res)) {
        await maybeEvaluateLevel(deps, userId, 'ja');
      }
      return res;
    },
    listReadingSets: listReadingSets.bind(undefined, deps),
    saveReadingSet: saveReadingSet.bind(undefined, deps),
    recordReadingReview: recordReadingReview.bind(undefined, deps),
    recordReadingPractice: recordReadingPractice.bind(undefined, deps),
    getBeginnerTrail: getBeginnerTrail.bind(undefined, deps),
  };
}

export type CurriculumRepository = ReturnType<typeof createCurriculumRepository>;
