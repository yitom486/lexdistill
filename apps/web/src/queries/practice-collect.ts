import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GeneratedQuestionSchema } from '@lexdistill/protocol';
import { z } from 'zod';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import {
  localPracticeCollections, localPracticeItems, localPracticeToCards, usesLocalReview,
} from '../platform/local-review.js';

const id = z.string().min(1).refine(s => s.trim() === s);
const collection = z.object({
  id, title: z.string(), intent: z.string(), createdAt: z.string().datetime({ offset: true }),
});
const item = z.object({
  id, collectionId: id, sortOrder: z.number().int().nonnegative(), skillIds: z.array(z.string()),
  question: GeneratedQuestionSchema.pick({
    prompt: true, content: true, correctAnswer: true, explanation: true, testedSkillId: true,
  }),
});
const receipt = z.object({
  createdCount: z.number().int().nonnegative(), cardIds: z.array(id), skippedItemIds: z.array(id),
});
function unique(rows: { id: string }[]) {
  return new Set(rows.map(row => row.id)).size === rows.length;
}

function usePracticeScope(userOverride?: string, languageOverride?: TrackLanguage) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = userOverride || profile.userId || DEFAULT_USER_ID;
  const language = languageOverride ?? normalizeTrackLanguage(profile.targetLanguage);
  const local = usesLocalReview(userId);
  return { userId, language, local };
}

const offline = { networkMode: 'always', retry: false, gcTime: 0 } as const;

export function usePracticeCollectionsQuery(userOverride?: string, languageOverride?: TrackLanguage) {
  const { userId, language, local } = usePracticeScope(userOverride, languageOverride);
  return useQuery({
    queryKey: [...QUERY_KEYS.PRACTICE_COLLECTIONS, userId, language, local],
    ...(local ? offline : {}),
    queryFn: async () => {
      if (local) {
        const page = z.object({
          userId: z.literal(userId), language: z.literal(language),
          collections: z.array(collection).max(20).refine(unique),
        }).safeParse(await localPracticeCollections(language));
        if (!page.success) throw new Error('练习集合回执与当前档案或语种不符。');
        return page.data.collections;
      }
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/collections/${encodeURIComponent(userId)}?lang=${language}`
      );
      if (!res.ok) throw new Error('加载练习队列失败');
      return (await res.json()) as z.infer<typeof collection>[];
    },
  });
}

export function usePracticeItemsQuery(collectionId: string | null, userOverride?: string, languageOverride?: TrackLanguage) {
  const { userId, language, local } = usePracticeScope(userOverride, languageOverride);
  return useQuery({
    queryKey: [...QUERY_KEYS.PRACTICE_ITEMS, userId, collectionId, language, local],
    enabled: Boolean(collectionId),
    ...(local ? offline : {}),
    queryFn: async () => {
      if (!collectionId) throw new Error('请先选择练习集合。');
      if (local) {
        const page = z.object({
          userId: z.literal(userId), language: z.literal(language), collectionId: z.literal(collectionId),
          items: z.array(item).refine(unique),
        }).safeParse(await localPracticeItems(language, collectionId));
        if (!page.success || page.data.items.some(row => row.collectionId !== collectionId)) {
          throw new Error('练习条目回执与当前集合不符。');
        }
        return page.data.items;
      }
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/collections/${encodeURIComponent(userId)}/${encodeURIComponent(collectionId)}/items`
      );
      if (!res.ok) throw new Error('加载练习条目失败');
      return (await res.json()) as z.infer<typeof item>[];
    },
  });
}

export function usePracticeItemsToCardsMutation(userOverride?: string, languageOverride?: TrackLanguage) {
  const queryClient = useQueryClient();
  const { userId, language, local } = usePracticeScope(userOverride, languageOverride);
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    meta: { reportsErrorInline: true },
    mutationFn: async ({ collectionId, itemIds: selection }: { collectionId: string; itemIds: string[] }) => {
      const itemIds = [...new Set(selection.map(key => key.trim()).filter(Boolean))];
      if (!collectionId || !itemIds.length) throw new Error('请先选择练习条目。');
      if (itemIds.length > 50) throw new Error('单次最多转入 50 张闪卡。');
      if (local) {
        const response = receipt.extend({
          userId: z.literal(userId), language: z.literal(language), collectionId: z.literal(collectionId),
          itemIds: z.array(id),
        }).safeParse(await localPracticeToCards(language, collectionId, itemIds));
        if (!response.success) throw new Error('转卡回执与当前集合不符。');
        const data = response.data;
        const skipped = new Set(data.skippedItemIds);
        if (data.itemIds.length !== itemIds.length || data.itemIds.some((key, i) => itemIds[i] !== key) ||
            skipped.size !== data.skippedItemIds.length || data.skippedItemIds.some(key => !itemIds.includes(key)) ||
            data.createdCount !== data.cardIds.length || new Set(data.cardIds).size !== data.createdCount ||
            data.createdCount + skipped.size !== itemIds.length) {
          throw new Error('转卡回执与勾选条目不符，请重新核对。');
        }
        return data;
      }
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/items/${encodeURIComponent(userId)}/to-cards`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemIds }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { userMessage?: string } | null;
        throw new Error(body?.userMessage || '转入复习失败');
      }
      return receipt.parse(await res.json());
    },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.CARDS }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PRACTICE_COLLECTIONS }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PRACTICE_ITEMS }),
      ...(local ? [queryClient.invalidateQueries({ queryKey: ['desktop', 'local-review', language] })] : []),
    ]),
  });
}
