import type { QueryClient } from '@tanstack/react-query';
import { LearnerProfileSchema, type TargetLanguageCode } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { QUERY_KEYS } from './query-keys.js';

export function fetchLanguageProfile(client: QueryClient, userId: string, lang: TargetLanguageCode) {
  return client.fetchQuery({
    queryKey: [...QUERY_KEYS.PROFILE, userId, lang, 'settings'],
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(userId)}?lang=${lang}`, { signal });
      if (!res.ok) throw new Error('学习档案读取失败');
      const saved = LearnerProfileSchema.parse((await res.json()).profile);
      if (saved.userId !== userId || saved.targetLanguage !== lang) throw new Error('学习档案与所选语种不匹配');
      return saved;
    },
  });
}
