import { useQuery, type QueryClient } from '@tanstack/react-query';
import { LearnerProfileSchema, type TargetLanguageCode } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { localProgress, usesLocalReview } from '../platform/local-review.js';
import { refreshDesktopProgress } from '../stores/useUserProfileStore.js';
import { QUERY_KEYS } from './query-keys.js';

export function fetchLanguageProfile(client: QueryClient, userId: string, lang: TargetLanguageCode) {
  return client.fetchQuery({
    queryKey: [...QUERY_KEYS.PROFILE, userId, lang, 'settings'],
    staleTime: 0,
    retry: false,
    networkMode: usesLocalReview(userId) ? 'always' : 'online',
    queryFn: async ({ signal }) => {
      if (usesLocalReview(userId)) return (await localProgress(lang)).profile;
      const res = await fetch(`${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(userId)}?lang=${lang}`, { signal });
      if (!res.ok) throw new Error('学习档案读取失败');
      const saved = LearnerProfileSchema.parse((await res.json()).profile);
      if (saved.userId !== userId || saved.targetLanguage !== lang) throw new Error('学习档案与所选语种不匹配');
      return saved;
    },
  });
}

export function untilNextLearningDay(day: string | undefined) {
  if (!day) return false;
  return Math.max(1000, Date.parse(day + 'T00:00:00Z') + 86_400_000 - Date.now());
}

/** Invalidate with DAILY_TASK after activity. Only the full app updates the persisted profile. */
export function useDesktopProgress(userId: string, mode: 'app' | 'review', language?: TargetLanguageCode) {
  return useQuery({
    queryKey: [...QUERY_KEYS.DAILY_TASK, 'desktop', userId, mode, language ?? 'active'],
    enabled: usesLocalReview(userId),
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 0,
    queryFn: ({ signal }) => mode === 'app' ? refreshDesktopProgress(signal) : localProgress(language),
    refetchInterval: query => query.state.error ? false : untilNextLearningDay(query.state.data?.dailyTask.activityDate),
  });
}
