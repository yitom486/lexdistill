import { z } from 'zod';
import { EncounteredTermSchema, TargetLanguageSchema, type EncounteredTerm } from '@lexdistill/protocol';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { localTermExamples, localBackfillEncounters, localPitchLexicon, localDictionaryHistory, localEncounteredTerms, usesLocalReview } from '../platform/local-review.js';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { logger } from '@lexdistill/shared';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import type { PitchLexiconItem } from './dictionary-queries.js';

const historyItems = z.array(z.object({
  query: z.string().refine(value => value.trim().length > 0),
  hitCount: z.number().int().nonnegative().safe(),
  topEntryId: z.string().min(1).optional(),
  createdAt: z.string().datetime({ offset: true }),
})).refine(rows => new Set(rows.map(row => row.query)).size === rows.length);
const localHistory = z.object({ userId: z.string(), language: TargetLanguageSchema, items: historyItems });
export type DictionaryHistoryItem = z.infer<typeof historyItems>[number];

export function useDictionaryHistoryQuery(language: TrackLanguage, limit = 8) {
  const userId = useUserProfileStore(s => s.profile.userId);
  const local = usesLocalReview(userId);
  const take = Number.isFinite(limit) ? Math.max(1, Math.min(20, Math.floor(limit))) : 8;
  return useQuery<DictionaryHistoryItem[]>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'history', language, userId, take, local ? 'local' : 'gateway'],
    ...(local ? { networkMode: 'always' as const, retry: false, gcTime: 0 } : {}),
    staleTime: local ? 0 : 30_000,
    queryFn: async ({ signal }) => {
      const invalid = new Error('查词记录读取失败，请重试。');
      if (local) {
        const result = localHistory.safeParse(await localDictionaryHistory(language, take));
        if (!result.success || result.data.userId !== userId || result.data.language !== language ||
            result.data.items.length > take) throw invalid;
        return result.data.items;
      }
      const url = `${GATEWAY_BASE_URL}/api/dictionary/history/${encodeURIComponent(userId)}?lang=${language}&limit=${take}`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw invalid;
      const result = historyItems.safeParse(await response.json());
      if (!result.success || result.data.length > take) throw invalid;
      return result.data;
    },
  });
}

export type EncounteredTermItem = EncounteredTerm;

const recentTerms = EncounteredTermSchema.array();
const localPage = z.object({
  userId: z.string(), language: TargetLanguageSchema, terms: recentTerms,
});

function validateTerms(terms: EncounteredTerm[], userId: string, language: TrackLanguage, limit: number) {
  if (terms.length > limit || new Set(terms.map(t => t.termKey)).size !== terms.length ||
      terms.some(t => t.userId !== userId || t.language !== language ||
        !t.termKey.trim() || !t.headword.trim() || !Number.isSafeInteger(t.exposureCount) ||
        t.exposureCount < 1 || t.lookupCount + t.readCount > t.exposureCount ||
        !Number.isFinite(Date.parse(t.firstSeenAt)) || !Number.isFinite(Date.parse(t.lastSeenAt)))) {
    throw new Error('相遇词与当前档案不符，请重新读取。');
  }
  return terms;
}

/** 先按最近相遇截取，再由热力面板按次数展示。 */
export function useEncounteredTermsQuery(language: TrackLanguage, limit = 50) {
  const userId = useUserProfileStore(s => s.profile.userId);
  const local = usesLocalReview(userId);
  const take = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 50;
  return useQuery<EncounteredTerm[]>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'encountered', language, userId, take],
    ...(local ? { networkMode: 'always' as const, retry: false, gcTime: 0 } : {}),
    staleTime: local ? 0 : 30_000,
    queryFn: async ({ signal }) => {
      if (local) {
        const page = localPage.safeParse(await localEncounteredTerms(language, take));
        if (!page.success || page.data.userId !== userId || page.data.language !== language) {
          throw new Error('本地相遇词读取失败，请重试。');
        }
        return validateTerms(page.data.terms, userId, language, take);
      }
      const url = `${GATEWAY_BASE_URL}/api/encountered-terms/${encodeURIComponent(userId)}?lang=${language}&limit=${take}`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error('相遇词读取失败，请重试。');
      const result = recentTerms.safeParse(await response.json());
      if (!result.success) throw new Error('相遇词数据无效，请重试。');
      return validateTerms(result.data, userId, language, take);
    },
  });
}

/** 查词历史冷启动回填相遇词（幂等；老用户一键点亮热力）。 */
export function useBackfillEncounteredTermsMutation(language: 'ja' | 'en' | 'ko') {
  const queryClient = useQueryClient();
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  const local = usesLocalReview(profileUserId);
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (): Promise<{ terms: number; occurrences: number }> => {
      if (local) return localBackfillEncounters(language);
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/encountered-terms/${encodeURIComponent(profileUserId)}/backfill?lang=${language}`,
        { method: 'POST' }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '回填失败，请稍后重试。');
      }
      const data: unknown = await response.json().catch(() => null);
      const rec = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
      return {
        terms: typeof rec.terms === 'number' ? rec.terms : 0,
        occurrences: typeof rec.occurrences === 'number' ? rec.occurrences : 0,
      };
    },
    onSuccess: () => queryClient.invalidateQueries({
      queryKey: [...QUERY_KEYS.DICTIONARY, 'encountered', language, profileUserId],
    }),
  });
}

export type TermExampleItem = {
  sentence: string;
  translation: string;
  cached: boolean;
};

/**
 * 词条例句（网关缓存优先，未命中且已连模型则生成入库；失败回 null 由调用方隐藏）。
 * queryKey 带词面+读音，staleTime 1 小时（例句永久有效，生成后不再变）。
 */
export function useTermExamplesQuery(
  language: 'ja' | 'en' | 'ko',
  headword: string,
  opts?: { reading?: string; meanings?: string[]; enabled?: boolean }
) {
  const userId = useUserProfileStore(s => s.profile.userId || DEFAULT_USER_ID);
  const local = usesLocalReview(userId);
  const normalized = headword.trim();
  const params = new URLSearchParams({ lang: language, headword: normalized });
  if (opts?.reading) params.set('reading', opts.reading);
  if (opts?.meanings?.length) params.set('meanings', opts.meanings.slice(0, 4).join('；'));
  // 例句生成走所选运行时（缺席走默认 codex-native；DB 缓存命中时本参数无影响）。
  const runtimeId = usePreferencesStore.getState().agentRuntimeId;
  if (runtimeId) params.set('runtimeId', runtimeId);
  return useQuery<TermExampleItem[] | null>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'examples', language, normalized, opts?.reading ?? '', userId, local, runtimeId],
    ...(local ? { networkMode: 'offlineFirst' as const, retry: false } : {}),
    enabled: Boolean(normalized) && (opts?.enabled ?? true),
    queryFn: async ({ signal }) => {
      if (local) {
        const reading = opts?.reading ?? '';
        const result = z.object({
          language: z.literal(language), headword: z.literal(normalized), reading: z.literal(reading),
          examples: z.array(z.object({
            sentence: z.string().min(1), translation: z.string(), cached: z.literal(true),
          })).max(2),
        }).safeParse(await localTermExamples({ language, headword: normalized, reading }));
        if (!result.success) throw new Error('例句回执与当前词条不符。');
        if (result.data.examples.length) return result.data.examples;
        if (signal.aborted) return null;
        if (!onlineManager.isOnline()) throw new Error('离线时无法生成例句，联网后重试。');
      }
      try {
        const response = await fetch(
          `${GATEWAY_BASE_URL}/api/dictionary/examples?${params.toString()}`, { signal }
        );
        if (!response.ok) return null;
        const data: unknown = await response.json().catch(() => null);
        const list =
          typeof data === 'object' && data !== null && 'examples' in data
            ? (data as { examples: unknown }).examples
            : null;
        if (!Array.isArray(list)) return null;
        const out: TermExampleItem[] = [];
        for (const e of list) {
          if (!e || typeof e !== 'object') continue;
          const rec = e as Record<string, unknown>;
          if (typeof rec.sentence !== 'string' || typeof rec.translation !== 'string') continue;
          out.push({ sentence: rec.sentence, translation: rec.translation, cached: rec.cached === true });
        }
        return out;
      } catch (e) {
        logger.debug('[useTermExamplesQuery] failed', e);
        return null;
      }
    },
    staleTime: 1000 * 60 * 60,
  });
}

const label = z.string().min(1);
const pitchWord = z.object({
  kanji: label, kana: label, meaning: label, pitchType: label,
  pitchPattern: z.array(z.enum(['L', 'H'])).min(1),
});
const benchmark = pitchWord.extend({
  id: label, romaji: label, moraList: z.array(label).min(1), tip: label, contrastPair: pitchWord.optional(),
});

/** 课程声调基准词表，桌面构建和 Gateway 使用相同的课程数据。 */
export function usePitchLexiconQuery(search = '') {
  const local = usesLocalReview(useUserProfileStore(s => s.profile.userId || DEFAULT_USER_ID));
  return useQuery<PitchLexiconItem[]>({
    queryKey: [...QUERY_KEYS.PITCH, search, local ? 'local' : 'gateway'],
    ...(local ? { networkMode: 'always' as const, retry: false } : {}),
    queryFn: async () => {
      if (local) {
        const result = z.object({ query: z.literal(search), pitchEntries: z.array(benchmark) })
          .safeParse(await localPitchLexicon(search));
        if (!result.success || new Set(result.data.pitchEntries.map(e => e.id)).size !== result.data.pitchEntries.length) {
          throw new Error('声调基准词表返回格式异常。');
        }
        return result.data.pitchEntries.map(({ contrastPair, ...word }) => contrastPair ? { ...word, contrastPair } : word);
      }
      try {
        const qs = search ? `?q=${encodeURIComponent(search)}` : '';
        const res = await fetch(`${GATEWAY_BASE_URL}/api/curriculum/pitch${qs}`);
        if (!res.ok) throw new Error('暂时无法读取声调基准词表，请稍后重试。');
        const data = (await res.json()) as { pitchEntries?: PitchLexiconItem[] };
        if (!Array.isArray(data.pitchEntries)) throw new Error('声调基准词表返回格式异常。');
        return data.pitchEntries;
      } catch (e) {
        logger.debug('[usePitchLexiconQuery] gateway request failed', e);
        throw e instanceof Error ? e : new Error('暂时无法读取声调基准词表。');
      }
    },
    staleTime: 1000 * 60 * 10,
  });
}

/** 动态生成或抓取阅读套题 (Hono RPC) */
