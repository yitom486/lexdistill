import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { logger } from '@lexdistill/shared';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import type { PitchLexiconItem } from './dictionary-queries.js';

export type DictionaryHistoryItem = {
  query: string;
  hitCount: number;
  topEntryId?: string;
  createdAt: string;
};

/** 最近查词（画像信号 + 面板快捷入口）。 */
export function useDictionaryHistoryQuery(language: 'ja' | 'en' | 'ko', limit = 8) {
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  return useQuery<DictionaryHistoryItem[]>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'history', language, profileUserId],
    queryFn: async () => {
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/dictionary/history/${encodeURIComponent(profileUserId)}?lang=${language}&limit=${limit}`
      );
      if (!response.ok) return [];
      const data: unknown = await response.json().catch(() => null);
      return Array.isArray(data) ? (data as DictionaryHistoryItem[]) : [];
    },
    staleTime: 1000 * 30,
  });
}

export type EncounteredTermItem = {
  userId: string;
  language: string;
  termKey: string;
  headword: string;
  reading?: string;
  status: 'new' | 'collected' | 'reviewing' | 'mastered';
  exposureCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  flashcardId?: string;
};

/** 相遇词热力（查词/收藏/阅读“见过”信号聚合，按最近相遇倒序）。 */
export function useEncounteredTermsQuery(language: 'ja' | 'en' | 'ko', limit = 50) {
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  return useQuery<EncounteredTermItem[]>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'encountered', language, profileUserId],
    queryFn: async () => {
      // R06：失败直接抛出（调用方区分成功空与读取失败）；其余不变
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/encountered-terms/${encodeURIComponent(profileUserId)}?lang=${language}&limit=${limit}`
      );
      if (!response.ok) {
        throw new Error('相遇词读取失败，请重试。');
      }
      const data: unknown = await response.json().catch(() => null);
      if (!Array.isArray(data)) {
        throw new Error('相遇词读取失败，请重试。');
      }
      return (data as Array<Record<string, unknown>>)
        .filter((r) => typeof r.headword === 'string' && typeof r.termKey === 'string')
        .map((r): EncounteredTermItem => ({
          userId: typeof r.userId === 'string' ? r.userId : '',
          language: typeof r.language === 'string' ? r.language : language,
          termKey: r.termKey as string,
          headword: r.headword as string,
          status:
            r.status === 'collected' || r.status === 'reviewing' || r.status === 'mastered'
              ? r.status
              : ('new' as const),
          exposureCount: typeof r.exposureCount === 'number' ? r.exposureCount : 1,
          firstSeenAt: typeof r.firstSeenAt === 'string' ? r.firstSeenAt : '',
          lastSeenAt: typeof r.lastSeenAt === 'string' ? r.lastSeenAt : '',
          ...(typeof r.reading === 'string' ? { reading: r.reading } : {}),
          ...(typeof r.flashcardId === 'string' ? { flashcardId: r.flashcardId } : {}),
        }));
    },
    staleTime: 1000 * 30,
  });
}

/** 查词历史冷启动回填相遇词（幂等；老用户一键点亮热力）。 */
export function useBackfillEncounteredTermsMutation(language: 'ja' | 'en' | 'ko') {
  const queryClient = useQueryClient();
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  return useMutation({
    mutationFn: async (): Promise<{ terms: number; occurrences: number }> => {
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY });
    },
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
  const normalized = headword.trim();
  const params = new URLSearchParams({ lang: language, headword: normalized });
  if (opts?.reading) params.set('reading', opts.reading);
  if (opts?.meanings?.length) params.set('meanings', opts.meanings.slice(0, 4).join('；'));
  // 例句生成走所选运行时（缺席走默认 codex-native；DB 缓存命中时本参数无影响）。
  const runtimeId = usePreferencesStore.getState().agentRuntimeId;
  if (runtimeId) params.set('runtimeId', runtimeId);
  return useQuery<TermExampleItem[] | null>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'examples', language, normalized, opts?.reading ?? ''],
    enabled: Boolean(normalized) && (opts?.enabled ?? true),
    queryFn: async () => {
      try {
        const response = await fetch(
          `${GATEWAY_BASE_URL}/api/dictionary/examples?${params.toString()}`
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

/** 声调基准词表（Gateway curriculum，非 OJAD） */
export function usePitchLexiconQuery(search = '') {
  return useQuery<PitchLexiconItem[]>({
    queryKey: [...QUERY_KEYS.PITCH, search],
    queryFn: async () => {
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
