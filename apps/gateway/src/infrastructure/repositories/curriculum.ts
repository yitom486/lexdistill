import { isOk, type Result, BusinessError } from '@lexdistill/shared';
import type { DesktopCurriculum } from '../desktop-curriculum.js';
import { desktopOwner } from '../desktop-owner.js';
import type { AdaptiveKanaQueueOptions } from '@lexdistill/learner-core';
import type { ReadingPassageSet, ReadingPassageOrigin, HangulScriptType } from '@lexdistill/protocol';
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

export function createCurriculumRepository(
  deps: RepoDeps,
  native: () => DesktopCurriculum | undefined = () => undefined
) {
  const forUser = (id: string) => (id === desktopOwner ? native() : undefined);
  return {
    courseFor: forUser,
    listLessons: (userId: string, language: string) =>
      forUser(userId)?.lessons(language) ?? listLessons(deps, userId, language),
    completeLesson: (userId: string, skillId: string) =>
      forUser(userId)?.complete(skillId) ?? completeLesson(deps, userId, skillId),
    getTextbookFocus: getTextbookFocus.bind(undefined, deps),
    getCourseRoute: getCourseRoute.bind(undefined, deps),
    getCurriculumKana: (kind?: string) => native()?.kana(kind) ?? getCurriculumKana(deps, kind),
    getAdaptiveKanaQueue: (userId: string, options?: AdaptiveKanaQueueOptions) =>
      forUser(userId)?.queue(options) ?? getAdaptiveKanaQueue(deps, userId, options),
    getCurriculumHangul: (kind?: string) => native()?.hangul(kind) ?? getCurriculumHangul(deps, kind),
    async recordHangulPractice(
      userId: string,
      hangulId: string,
      isCorrect: boolean,
      scriptType: HangulScriptType = 'CONSONANT',
      requestId?: string
    ): Promise<Result<{ proficiency: number }, BusinessError>> {
      const course = forUser(userId);
      if (course) return course.drill('ko', hangulId, isCorrect, scriptType, requestId);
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
      scriptType: 'HIRAGANA' | 'KATAKANA' | 'ROMAJI' = 'HIRAGANA',
      requestId?: string
    ): Promise<Result<{ proficiency: number }, BusinessError>> {
      const course = forUser(userId);
      if (course) return course.drill('ja', kanaId, isCorrect, scriptType, requestId);
      const res = await recordKanaPractice(deps, userId, kanaId, isCorrect, scriptType);
      if (isOk(res)) {
        await maybeEvaluateLevel(deps, userId, 'ja');
      }
      return res;
    },
    listReadingSets: (
      userId: string,
      origin?: ReadingPassageOrigin,
      language?: ReadingPassageSet['language']
    ) => forUser(userId)?.readings(origin, language) ?? listReadingSets(deps, userId, origin, language),
    saveReadingSet: (userId: string, set: ReadingPassageSet) =>
      forUser(userId)?.save(set) ?? saveReadingSet(deps, userId, set),
    recordReadingReview: recordReadingReview.bind(undefined, deps),
    recordReadingPractice: recordReadingPractice.bind(undefined, deps),
    getBeginnerTrail: getBeginnerTrail.bind(undefined, deps),
  };
}

export type CurriculumRepository = ReturnType<typeof createCurriculumRepository>;
