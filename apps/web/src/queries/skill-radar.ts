import { useQuery } from '@tanstack/react-query';
import { parseRadar, type SkillRadarData } from '@lexdistill/learner-core';
export type { SkillRadarData } from '@lexdistill/learner-core';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { localSkillRadar, usesLocalReview } from '../platform/local-review.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { QUERY_KEYS } from './query-keys.js';

export function useLearnerProfileQuery(userIdOverride?: string, langOverride?: TrackLanguage) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = userIdOverride ?? profile.userId;
  const language = normalizeTrackLanguage(langOverride ?? profile.targetLanguage);
  const local = usesLocalReview(userId);
  return useQuery<SkillRadarData>({
    queryKey: [...QUERY_KEYS.PROFILE, userId, language, 'skills'],
    ...(local ? { networkMode: 'always' as const, retry: false, gcTime: 0 } : {}),
    staleTime: local ? 0 : 120_000,
    queryFn: async ({ signal }) => {
      if (local) return parseRadar(await localSkillRadar(language), userId, language, true);
      const url = `${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(userId)}?lang=${language}`;
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error('学情画像读取失败，请重试。');
      return parseRadar(await res.json(), userId, language, false);
    },
  });
}
