import {desktopOwner} from '../desktop-owner.js';
import type {DesktopStudy} from '../desktop-study-plan.js';
import type {FocusTarget} from '@lexdistill/protocol';
import { assessment } from '../../modules/learning-progress/assessment/assessment.js';
import { practiceHistory, topicGroups } from '../../modules/learning-progress/persistence/practice-history.js';
import {
  examBoard,
  examReview,
  submitExam,
} from '../../modules/learning-progress/persistence/exam-practice.js';
import { updateDailyWarmup } from '../../modules/learning-progress/persistence/daily-warmup.js';
import { isOk, ok, err, type Result, BusinessError, inferLanguageFromSkillId } from '@lexdistill/shared';
import type { QuizAttemptRecord, StudyGateSnapshot } from '@lexdistill/learner-core';
import {
  maybeEvaluateLevel,
  getLevelInfo,
  setTrackLevel,
} from '../../modules/learning-progress/persistence/level.js';
import { listCompletedLessonSkills, listLessonSkills } from '@lexdistill/storage-sqlite';
import {
  getLearnerProfile,
  updateLearnerProfile,
  getProfileSnapshot,
  saveSkillMetric,
} from '../../modules/learning-progress/persistence/profile.js';
import {
  getDailyTaskProgress,
  getActivityHistory,
  recordDailyActivity,
  getOrCreateDailyStudyPlan,
  completeDailyPlanStep,
} from '../../modules/learning-progress/persistence/activity-plan.js';
import { recordQuizAttempt } from '../../modules/practice/persistence/questions.js';
import {
  saveMistake,
  getMistakes,
  resolveMistake,
  retryMistake,
} from '../../modules/learning-progress/persistence/mistakes.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createProgressRepository(deps:RepoDeps,native:()=>DesktopStudy['previewEvidence']|undefined=()=>undefined) {
  return {
    getLevelInfo: getLevelInfo.bind(undefined, deps),
    setTrackLevel: setTrackLevel.bind(undefined, deps),
    async getStudyGate(userId: string, language: string): Promise<Result<StudyGateSnapshot, BusinessError>> {
      const levelRes = await getLevelInfo(deps, userId, language);
      if (!isOk(levelRes)) return err(levelRes.error);
      const completedRes = await listCompletedLessonSkills(deps, userId);
      if (!isOk(completedRes)) return err(completedRes.error);
      const lessonsRes = await listLessonSkills(deps, language);
      if (!isOk(lessonsRes)) return err(lessonsRes.error);
      return ok({
        level: levelRes.value.level,
        completedSkills: completedRes.value,
        lessonSkills: lessonsRes.value,
      });
    },
    getLearnerProfile: getLearnerProfile.bind(undefined, deps),
    updateLearnerProfile: updateLearnerProfile.bind(undefined, deps),
    getDailyTaskProgress: getDailyTaskProgress.bind(undefined, deps),
    getActivityHistory: getActivityHistory.bind(undefined, deps),
    recordDailyActivity: recordDailyActivity.bind(undefined, deps),
    getOrCreateDailyStudyPlan: getOrCreateDailyStudyPlan.bind(undefined, deps),
    assessment(userId: string, language: Parameters<typeof practiceHistory>[2]) {
      const service=assessment(deps,{userId,language});
      const preview=userId===desktopOwner?native():undefined;
      return {
        ...service,
        previewCoach:(paperId:string)=>preview?.coach(language,paperId)??service.coachSnapshot(paperId),
        previewFocus:(target:FocusTarget)=>preview?.focus(language,target)??service.focusSnapshot(target),
      };
    },
    practiceHistory: practiceHistory.bind(undefined, deps),
    topicGroups: topicGroups.bind(undefined, deps),
    examBoard: examBoard.bind(undefined, deps),
    examReview: examReview.bind(undefined, deps),
    submitExam: submitExam.bind(undefined, deps),
    updateDailyWarmup: updateDailyWarmup.bind(undefined, deps),
    completeDailyPlanStep: completeDailyPlanStep.bind(undefined, deps),
    getProfileSnapshot: getProfileSnapshot.bind(undefined, deps),
    saveSkillMetric: saveSkillMetric.bind(undefined, deps),
    async recordQuizAttempt(attempt: QuizAttemptRecord): Promise<Result<void, BusinessError>> {
      const res = await recordQuizAttempt(deps, attempt);
      if (isOk(res)) {
        // 等级自动边：做题落盘后求值一次；失败静默，不挡主路径。
        await maybeEvaluateLevel(deps, attempt.userId, inferLanguageFromSkillId(attempt.testedSkillId));
      }
      return res;
    },
    saveMistake: saveMistake.bind(undefined, deps),
    getMistakes: getMistakes.bind(undefined, deps),
    resolveMistake: resolveMistake.bind(undefined, deps),
    retryMistake: retryMistake.bind(undefined, deps),
  };
}
