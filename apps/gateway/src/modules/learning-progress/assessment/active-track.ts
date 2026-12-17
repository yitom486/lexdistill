import { and, eq } from 'drizzle-orm';
import { learnerLanguageProfiles as tracks, learnerProfiles as profiles } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { invalid, type Scope } from './item-versions.js';

export function activeTrack(deps: RepoDeps, scope: Scope) {
  const goal = deps.db.select({
    studyGoal: tracks.studyGoal, conversationGoal: tracks.conversationGoal,
    examTargetScore: tracks.examTargetScore, examDate: tracks.examDate,
  }).from(tracks).innerJoin(profiles, eq(tracks.userId, profiles.userId))
    .where(and(eq(tracks.userId, scope.userId), eq(tracks.language, scope.language),
      eq(profiles.targetLanguage, scope.language))).get();
  if (!goal) invalid('当前学员或学习语种已变化，请切换后重新预览。');
  return goal;
}
