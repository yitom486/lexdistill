import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HangulItem, HangulScriptType, KanaItem } from '@lexdistill/protocol';
import { logger } from '@lexdistill/shared';
import { detectTauri } from '../platform/capabilities.js';
import { usesLocalReview } from '../platform/local-review.js';
import { curriculumOptions, localKana, localHangul, localKanaQueue } from '../platform/curriculum.js';
import { recordDrill, kanaWords, hangulWords } from '../platform/drills.js';
import { apiClient } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

export function useCurriculumKanaQuery(type?: string) {
  const local = detectTauri();
  return useQuery<KanaItem[]>({
    ...(local ? curriculumOptions : {}),
    queryKey: [...QUERY_KEYS.KANA, type ?? 'ALL'],
    queryFn: async () => {
      if (local) return localKana(type);
      try {
        const res = await apiClient.api.curriculum.kana.$get({
          query: type ? { type } : {},
        });
        if (res.ok) {
          const list = await res.json();
          if (Array.isArray(list) && list.length > 0) {
            return list as KanaItem[];
          }
        }
      } catch (e) {
        logger.debug('[useCurriculumKanaQuery] Hono RPC fallback to local memory', e);
      }
      return [];
    },
    staleTime: 1000 * 60 * 30, // 课程底座几乎不变，长效缓存 30 分钟
  });
}

type AdaptiveKanaQueueScriptType = 'HIRAGANA' | 'KATAKANA' | 'ROMAJI';

interface AdaptiveKanaQueueQueryOptions {
  types?: readonly string[];
  kanaIds?: readonly string[];
  scriptType?: AdaptiveKanaQueueScriptType;
  limit?: number;
  round?: number;
  enabled?: boolean;
}

/** 按用户逐项 FSRS 状态读取本轮假名题目。 */
export function useAdaptiveKanaQueueQuery(
  options: AdaptiveKanaQueueQueryOptions = {},
  userId = DEFAULT_USER_ID
) {
  const types = options.types ?? [];
  const scriptType = options.scriptType ?? 'HIRAGANA';
  const limit = options.limit ?? 10;
  const round = options.round ?? 0;
  const local = usesLocalReview(userId);

  return useQuery<KanaItem[]>({
    ...(local ? curriculumOptions : {}),
    queryKey: [...QUERY_KEYS.KANA_ADAPTIVE, userId, types, scriptType, limit, round, options.kanaIds ?? null],
    enabled: options.enabled ?? true,
    queryFn: async () => {
      if (local) return localKanaQueue({
        types: [...types], scriptType, limit,
        ...(options.kanaIds && { kanaIds: [...options.kanaIds] }),
      });
      try {
        const res = await apiClient.api.curriculum.kana.queue[':userId'].$get({
          param: { userId },
          query: {
            types: types.join(','),
            scriptType,
            limit: String(limit),
            ...(options.kanaIds ? { kanaIds: options.kanaIds.join(',') } : {}),
          },
        });
        if (res.ok) {
          const list = await res.json();
          return Array.isArray(list) ? (list as KanaItem[]) : [];
        }
      } catch (e) {
        logger.debug('[useAdaptiveKanaQueueQuery] Failed to load adaptive kana queue', e);
      }
      return [];
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

function useDrillUpdates(userId: string) {
  const client = useQueryClient();
  return () => {
    for (const queryKey of [QUERY_KEYS.PROFILE, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.DAILY_TASK, QUERY_KEYS.ACTIVITY_HISTORY]) {
      void client.invalidateQueries({ queryKey });
    }
    // Keep the current round stable until the next queue is read.
    void client.invalidateQueries({ queryKey: [...QUERY_KEYS.KANA_ADAPTIVE, userId], refetchType: 'none' });
  };
}

/** 提交假名练习结果并回写画像。 */
export function useKanaPracticeMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  const onSuccess = useDrillUpdates(userId);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload: {
      kanaId: string;
      isCorrect: boolean;
      requestId?: string;
      scriptType?: 'HIRAGANA' | 'KATAKANA' | 'ROMAJI';
    }) => {
      if (local) return recordDrill('ja', {
        itemId: payload.kanaId, scriptType: payload.scriptType ?? 'HIRAGANA',
        requestId: payload.requestId ?? crypto.randomUUID(), isCorrect: payload.isCorrect,
      });
      try {
        const res = await apiClient.api.curriculum.kana.practice[':userId'].$post({
          param: { userId },
          json: {
            kanaId: payload.kanaId,
            isCorrect: payload.isCorrect,
            scriptType: payload.scriptType || 'HIRAGANA',
          },
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        logger.debug('[useKanaPracticeMutation] Failed to post kana practice', e);
      }
      throw new Error('假名练习保存失败，请重试。');
    },
    onSuccess,
  });
}

/** 谚文字母全表查询 (Hono RPC，课程底座长效缓存 30 分钟) */
export function useCurriculumHangulQuery(type?: string) {
  const local = detectTauri();
  return useQuery<HangulItem[]>({
    ...(local ? curriculumOptions : {}),
    queryKey: [...QUERY_KEYS.HANGUL, type ?? 'ALL'],
    queryFn: async () => {
      if (local) return localHangul(type);
      // R09c：失败直接抛出（调用方区分加载中/读取失败/成功空）；key/重试/staleTime 不变
      let res: { ok: boolean; status: number; json: () => Promise<unknown> };
      try {
        res = await apiClient.api.curriculum.hangul.$get({
          query: type ? { type } : {},
        });
      } catch (e) {
        logger.debug('[useCurriculumHangulQuery] failed to load hangul', e);
        throw new Error('谚文底座读取失败，请重试。');
      }
      if (!res.ok) {
        logger.debug('[useCurriculumHangulQuery] hangul request failed', res.status);
        throw new Error('谚文底座读取失败，请重试。');
      }
      const list = await res.json();
      if (!Array.isArray(list)) {
        logger.debug('[useCurriculumHangulQuery] unexpected hangul payload');
        throw new Error('谚文底座读取失败，请重试。');
      }
      return list as HangulItem[];
    },
    staleTime: 1000 * 60 * 30,
  });
}

/** 提交谚文练习结果并回写画像。 */
export function useHangulPracticeMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  const onSuccess = useDrillUpdates(userId);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload: {
      hangulId: string;
      isCorrect: boolean;
      requestId?: string;
      scriptType?: HangulScriptType;
    }) => {
      if (local) return recordDrill('ko', {
        itemId: payload.hangulId, scriptType: payload.scriptType ?? 'CONSONANT',
        requestId: payload.requestId ?? crypto.randomUUID(), isCorrect: payload.isCorrect,
      });
      // R09c：回写失败直接抛出，不伪装成功；调用方统计失败并在战报中如实说明
      let res: { ok: boolean; status: number; json: () => Promise<unknown> };
      try {
        res = await apiClient.api.curriculum.hangul.practice[':userId'].$post({
          param: { userId },
          json: {
            hangulId: payload.hangulId,
            isCorrect: payload.isCorrect,
            scriptType: payload.scriptType || 'CONSONANT',
          },
        });
      } catch (e) {
        logger.debug('[useHangulPracticeMutation] Failed to post hangul practice', e);
        throw new Error('练习成绩回写失败，请检查网关后重试。');
      }
      if (!res.ok) {
        logger.debug('[useHangulPracticeMutation] practice request failed', res.status);
        throw new Error('练习成绩回写失败，请检查网关后重试。');
      }
      return (await res.json()) as { success: boolean };
    },
    onSuccess,
  });
}

/** 双源阅读理解篇目查询 (AI 分级篇目 / 真实合规新闻) */
export type KanaWordItem = {
  id: string;
  /** 词典条目 id（可直接调收集接口转 FSRS 生词卡）。 */
  entryId: string;
  headword: string;
  /** 假名读音（听写播报与作答比对用）。 */
  kana: string;
  meanings: string[];
  /** TTS 朗读文本（即 kana）。 */
  audioText: string;
  sourceLabel: string;
};

/** 从本地词典抽取假名单词，供听写或词义巩固。 */
export function useGenerateKanaWordsMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload?: { count?: number; script?: 'HIRAGANA' | 'KATAKANA' }) => {
      if (local) return kanaWords(payload?.count || 8, payload?.script);
      const res = await apiClient.api.learning.content[':userId'].$post({
        param: { userId },
        json: {
          action: 'generate_kana_words',
          count: payload?.count || 8,
          collect: false,
          language: 'ja',
          ...(payload?.script ? { script: payload.script } : {}),
        },
      });
      if (!res.ok) throw new Error('生成假名单词失败');
      const data = (await res.json()) as { kanaWords?: KanaWordItem[] };
      if (!data.kanaWords?.length) throw new Error('假名单词为空');
      return data.kanaWords;
    },
  });
}

/** 韩语词语（听写选词/词义回想，韩语表层形 + 英文释义，无需输入法）。 */
export interface HangulWordItem {
  id: string;
  entryId: string;
  korean: string;
  meanings: string[];
  audioText: string;
  sourceLabel: string;
}

/** 调用 Gateway learning.content 生成韩语单词（词池=已安装韩语词典包，未安装抛错由 UI 显式引导）。 */
export function useGenerateHangulWordsMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload?: { count?: number }) => {
      if (local) return hangulWords(payload?.count || 8);
      const res = await apiClient.api.learning.content[':userId'].$post({
        param: { userId },
        json: {
          action: 'generate_hangul_words',
          count: payload?.count || 8,
          collect: false,
          language: 'ko',
        },
      });
      if (!res.ok) throw new Error('生成韩语单词失败');
      const data = (await res.json()) as { hangulWords?: HangulWordItem[] };
      if (!Array.isArray(data.hangulWords)) throw new Error('韩语单词内容无法读取，请重试。');
      return data.hangulWords;
    },
  });
}

/** 调用 Gateway learning.content 生成挖词听写 */
