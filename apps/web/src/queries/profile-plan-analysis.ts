import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CourseRouteSnapshot, UnitRouteItem, DailyStudyPlan } from '@lexdistill/learner-core';
import { LearningAnalysisReportSchema } from '@lexdistill/protocol';
import { logger } from '@lexdistill/shared';
import { localCompleteStep, localPlan, localRoute, localLevel } from '../platform/planning.js';
import { usesLocalReview } from '../platform/local-review.js';
import { localLearningAnalysis } from '../platform/local-analysis.js';
import { untilNextLearningDay } from './language-profile.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { coachScopeOf, usePreferencesStore } from '../stores/usePreferencesStore.js';
import { normalizeTrackLanguage } from '../learning/learning-shell.js';

/** P1-2 拆分：画像 / 计划 / 分析组（自 原聚合层 逐行平移，仅改 import）。 */

export { useLearnerProfileQuery } from './skill-radar.js';

export function useDailyPlanQuery(userIdOverride?: string, date?: string, langOverride?: string) {
  const profileUserId = useUserProfileStore(s => s.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const profileLang = useUserProfileStore((s) => s.profile.targetLanguage);
  const targetLanguage = normalizeTrackLanguage(langOverride || profileLang);

  const local = usesLocalReview(userId);
  return useQuery<DailyStudyPlan | null>({
    ...(local ? { ...curriculumOptions, gcTime: 0 } : {}),
    queryKey: [...QUERY_KEYS.DAILY_PLAN, userId, date ?? 'today', targetLanguage],
    refetchInterval: query => local && !date && !query.state.error
      ? untilNextLearningDay(query.state.data?.planDate) : false,
    queryFn: async ({ signal }) => {
      if (local) return localPlan(targetLanguage, date);
      const url = new URL(`${GATEWAY_BASE_URL}/api/learning/plan/${encodeURIComponent(userId)}`);
      url.searchParams.set('lang', targetLanguage);
      if (date) url.searchParams.set('date', date);
      const res = await fetch(url.toString(), { signal });
      if (!res.ok) throw new Error('今日学习计划读取失败，请重试。');
      return (await res.json()) as DailyStudyPlan;
    },
    staleTime: 1000 * 30,
  });
}

export type CourseRouteUnit = UnitRouteItem;
export type CourseRoute = CourseRouteSnapshot;

const STAGE_NAMES: Record<number, string> = { 0: '零基础', 1: '初学者', 2: '中级', 3: '高级' };

export function courseStageName(stage: number): string {
  return STAGE_NAMES[stage] ?? `阶段${stage}`;
}

/** 课程路线（长期路线 + 解锁态；失败返回 null，调用方隐藏横幅）。 */
export function useCourseRouteQuery(userIdOverride?: string, langOverride?: string) {
  const profileUserId = useUserProfileStore(s => s.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const profileLang = useUserProfileStore((s) => s.profile.targetLanguage);
  const targetLanguage = normalizeTrackLanguage(langOverride || profileLang);
  const local = usesLocalReview(userId);
  return useQuery<CourseRoute | null>({
    ...(local ? { ...curriculumOptions, gcTime: 0 } : {}),
    queryKey: [...QUERY_KEYS.PROFILE, userId, targetLanguage, 'course-route'],
    queryFn: async () => {
      if (local) return localRoute(targetLanguage);
      try {
        const res = await fetch(
          `${GATEWAY_BASE_URL}/api/course-route/${encodeURIComponent(userId)}?lang=${targetLanguage}`
        );
        if (!res.ok) return null;
        const data: unknown = await res.json().catch(() => null);
        const rec = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
        if (!Array.isArray(rec.units)) return null;
        return {
          units: rec.units as CourseRouteUnit[],
          nextUpId: typeof rec.nextUpId === 'string' ? rec.nextUpId : null,
        };
      } catch (e) {
        logger.debug('[useCourseRouteQuery] Failed to load course route', e);
      }
      return null;
    },
    staleTime: 1000 * 60,
  });
}

export function useCompletePlanStepMutation(userIdOverride?: string, langOverride?: string) {
  const profileUserId = useUserProfileStore(s => s.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const queryClient = useQueryClient();
  const profileLang = useUserProfileStore(s => s.profile.targetLanguage);
  const language = normalizeTrackLanguage(langOverride ?? profileLang);
  const local = usesLocalReview(userId);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload: { stepId: string; date: string; planId: string }) => {
      if (local) return localCompleteStep({ ...payload, language });
      const res = await fetch(`${GATEWAY_BASE_URL}/api/learning/plan/${userId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepId: payload.stepId, date: payload.date, language }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '暂时无法标记该步骤，请稍后重试。');
      }
      return (await res.json()) as DailyStudyPlan;
    },
    onError: () => {
      if (local) void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DAILY_PLAN, userId] });
    },
    onSuccess: (plan) => {
      queryClient.setQueryData<DailyStudyPlan | null>(
        [...QUERY_KEYS.DAILY_PLAN, userId, 'today', plan.language],
        current => {
          if (!current || current.id !== plan.id || current.planDate !== plan.planDate) return current;
          if (current.warmup && current.warmup.revision > (plan.warmup?.revision ?? -1)) {
            return { ...plan, warmup: current.warmup };
          }
          return plan;
        }
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
    },
  });
}

function useAnalysisScope(override?: string, lang?: string) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = override || profile.userId || DEFAULT_USER_ID;
  const language = normalizeTrackLanguage(lang ?? profile.targetLanguage);
  const runtimeId = usePreferencesStore(s => coachScopeOf(s, language).runtimeId || s.agentRuntimeId);
  const model = usePreferencesStore(s => coachScopeOf(s, language).modelId);
  const key = [...QUERY_KEYS.LEARNING_ANALYSIS, userId, language, runtimeId, model,
    profile.studyGoal, profile.conversationGoal, profile.examDate, profile.examTargetScore, profile.updatedAt];
  return { key, userId, language, runtimeId, model };
}

async function requestAnalysis(scope: ReturnType<typeof useAnalysisScope>, refresh: boolean, signal?: AbortSignal) {
  const { language, userId, runtimeId, model } = scope;
  const query = new URLSearchParams({ lang: language });
  if (refresh) {
    query.set('refresh', '1');
    if (runtimeId) query.set('runtimeId', runtimeId);
    if (model) query.set('model', model);
  }
  const res = await fetch(`${GATEWAY_BASE_URL}/api/learning/analysis/${encodeURIComponent(userId)}?${query}`, signal ? { signal } : {});
  if (!res.ok) throw new Error('学情读取失败，请稍后重试。');
  const parsed = LearningAnalysisReportSchema.safeParse(await res.json());
  if (!parsed.success || parsed.data.language !== language || parsed.data.userId !== userId) {
    throw new Error('学情报告与当前学员或语种不符，请重新读取。');
  }
  return parsed.data;
}

/** 被动请求只能触发本地规则，无模型调用。 */
export function useLearningAnalysisQuery(userId?: string, langOverride?: string, offline = false) {
  const scope = useAnalysisScope(userId, langOverride);
  const local = usesLocalReview(scope.userId);
  return useQuery({
    networkMode: local || offline ? 'always' : 'online',
    // A cached AI response from the full dashboard must never appear in local review.
    queryKey: offline ? [...scope.key, 'review'] : scope.key,
    queryFn: ({ signal }) => {
      if (local) return localLearningAnalysis(scope.language);
      if (offline) throw new Error('当前档案不支持离线分析。');
      return requestAnalysis(scope, false, signal);
    },
    refetchInterval: query => local && !query.state.error && query.state.data?.source === 'local-rules'
      ? untilNextLearningDay(query.state.data.generatedAt.slice(0, 10)) : false,
    staleTime: 0,
    retry: false,
  });
}

/** 显式触发才使用个人选择的模型，迟到结果只放回原来的查询。 */
export function useRefreshLearningAnalysisMutation(userId?: string, langOverride?: string) {
  const client = useQueryClient();
  const scope = useAnalysisScope(userId, langOverride);
  return useMutation({
    mutationFn: async () => ({ key: scope.key, report: await requestAnalysis(scope, true) }),
    retry: false,
    onSuccess: async ({ key, report }) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, report);
    },
  });
}

/** 新手带路阶段状态（与网关 trail 域同源，tab 均为合法 NavigationTab 子集）。 */
export interface TrailStageStatus {
  id: string;
  day: string;
  title: string;
  hint: string;
  tab: 'KANA' | 'HANGUL' | 'CARDS' | 'QUIZ' | 'READING';
  progress: number;
  done: boolean;
  locked: boolean;
  current: boolean;
  criterion: { kind: 'kana' | 'hangul' | 'cards' | 'quiz' | 'reading'; goal: number };
}

export interface BeginnerTrail {
  track: string;
  complete: boolean;
  stages: TrailStageStatus[];
}

export type LevelInfo = {
  level: 'NOVICE' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  hint: string;
};

/** 读取当前阶段与测评升级提示。 */
export function useLevelInfoQuery(userId = DEFAULT_USER_ID, langOverride?: string) {
  const profileLang = useUserProfileStore((s) => s.profile.targetLanguage);
  const targetLanguage = normalizeTrackLanguage(langOverride || profileLang);
  const local = usesLocalReview(userId);
  return useQuery<LevelInfo | null>({
    ...(local ? { ...curriculumOptions, gcTime: 0 } : {}),
    queryKey: [...QUERY_KEYS.PROFILE, userId, targetLanguage, 'level'],
    queryFn: async () => {
      if (local) return localLevel(targetLanguage);
      try {
        const res = await fetch(
          `${GATEWAY_BASE_URL}/api/level/${encodeURIComponent(userId)}?lang=${targetLanguage}`
        );
        if (!res.ok) throw new Error('定级信息读取失败，请重试。');
        const data: unknown = await res.json().catch(() => null);
        const rec = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
        if (
          (rec.level === 'NOVICE' ||
            rec.level === 'BEGINNER' ||
            rec.level === 'INTERMEDIATE' ||
            rec.level === 'ADVANCED') &&
          typeof rec.hint === 'string'
        ) {
          return { level: rec.level, hint: rec.hint };
        }
      } catch (e) {
        logger.debug('[useLevelInfoQuery] Failed to load level info', e);
        throw new Error('定级信息读取失败，请重试。');
      }
      throw new Error('定级信息数据无效，请重试。');
    },
    staleTime: 1000 * 30,
  });
}
