import { z } from 'zod';
import {
  DailyTaskProgressSchema,
  LearnerProfileSchema,
  TargetLanguageSchema,
  type TargetLanguageCode,
} from '@lexdistill/protocol';
import { buildProfileSnapshot, parseRadar } from '@lexdistill/learner-core';
import { buildAnalysisSnapshot } from '@lexdistill/learning';
import { ok, BusinessError, err } from '@lexdistill/shared';

export type AnalysisRequest = {
  operation: 'studyAnalysis';
  userId: string;
  language?: TargetLanguageCode | undefined;
};
const count = z.number().int().nonnegative().safe();
const invalid = () =>
  err(new BusinessError('E_ANALYSIS_SCOPE', '无法核对该档案和语种的学情，请重新读取。', 'LEARNER_STATE'));

// Startup and analysis must use the same owner, active track, and read transaction.
// Omitting language reads the saved track, including after a database-only restore.
export async function readDesktopState(
  send: (request: AnalysisRequest) => Promise<unknown>,
  userId: string,
  language?: TargetLanguageCode
) {
  const parsed = z
    .object({
      operation: z.literal('studyAnalysis'),
      userId: z.literal(userId),
      language: language ? z.literal(language) : TargetLanguageSchema,
      assembledAt: z.string().datetime(),
      profile: LearnerProfileSchema,
      dailyTask: DailyTaskProgressSchema.extend({ language: TargetLanguageSchema, readingCount: count }),
      radar: z.unknown(),
      dueCardsCount: count,
      unresolvedMistakesCount: count,
    })
    .strict()
    .safeParse(await send({ operation: 'studyAnalysis', userId, language }));
  if (!parsed.success) return invalid();
  const {
    profile,
    dailyTask,
    radar,
    assembledAt,
    language: track,
    dueCardsCount,
    unresolvedMistakesCount,
  } = parsed.data;
  if (
    profile.userId !== userId ||
    profile.targetLanguage !== track ||
    dailyTask.userId !== userId ||
    dailyTask.language !== track ||
    dailyTask.activityDate !== assembledAt.slice(0, 10) ||
    dailyTask.dailyGoalQuizzes !== profile.dailyGoalQuizzes ||
    dailyTask.dailyGoalCards !== profile.dailyGoalCards ||
    dailyTask.streakDays !== profile.streakDays
  )
    return invalid();
  try {
    const { allMetrics } = parseRadar(radar, userId, track, true);
    const snapshot = {
      ...buildProfileSnapshot(userId, track, profile.overallLevel, allMetrics),
      updatedAt: profile.updatedAt,
      profile,
      dailyTask,
    };
    return ok({ snapshot, dueCardsCount, unresolvedMistakesCount, assembledAt });
  } catch {
    return invalid();
  }
}

export function createDesktopAnalysis(send: (request: AnalysisRequest) => Promise<unknown>) {
  return async (userId: string, language?: TargetLanguageCode) => {
    const data = await readDesktopState(send, userId, language);
    if (!data.ok) return data;
    const { snapshot, dueCardsCount, unresolvedMistakesCount, assembledAt } = data.value;
    // Only the reduced analysis is shared with the model.
    return buildAnalysisSnapshot(
      {
        getProfileSnapshot: async () => ok(snapshot),
        getDueCardsCount: async () => ok(dueCardsCount),
        getUnresolvedMistakesCount: async () => ok(unresolvedMistakesCount),
      },
      { userId, language: snapshot.targetLanguage, assembledAt }
    );
  };
}
