import { useRef } from 'react';
import { desktopReadingTemplate, readingTopics, type DesktopReadingTemplate } from '@lexdistill/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalContent } from '../platform/content.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { usesLocalReview } from '../platform/local-review.js';
import { localGenerateReading, localReadingSets, localSubmitReading, localReviewReading } from '../platform/reading.js';
import { localTopics } from '../platform/catalog.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { ReadingReviewSchema, type SubmitReadingReview, ReadingReceiptSchema, ReadingPassageSetSchema, type SubmitReadingPractice, type ReadingPassageSet, type NewsTopic } from '@lexdistill/protocol';
import { logger } from '@lexdistill/shared';
import { apiClient } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { normalizeTrackLanguage } from '../learning/learning-shell.js';

export function useReadingSetsQuery(
  origin?: 'ai' | 'news' | 'user_import',
  lang?: 'JA' | 'EN' | 'KO',
  userId = DEFAULT_USER_ID,
  enabled = true,
) {
  const local = usesLocalReview(userId);
  return useQuery<ReadingPassageSet[]>({
    ...(local && { networkMode: 'always', retry: false }),
    enabled,
    queryKey: [...QUERY_KEYS.READING, userId, origin ?? 'ALL', lang ?? 'ALL'],
    queryFn: async () => {
      if (local) return localReadingSets(origin, lang);
      // R09b：失败直接抛出（调用方区分加载中/读取失败/成功空）；key/重试/staleTime 不变
      let res: { ok: boolean; status: number; json: () => Promise<unknown> };
      try {
        const query: Record<string, string> = {};
        if (origin) query.origin = origin;
        if (lang) query.lang = lang;
        res = await apiClient.api.reading.sets[':userId'].$get({
          param: { userId },
          query,
        });
      } catch (e) {
        logger.debug('[useReadingSetsQuery] failed to load sets', e);
        throw new Error('阅读篇目读取失败，请重试。');
      }
      if (!res.ok) {
        logger.debug('[useReadingSetsQuery] sets request failed', res.status);
        throw new Error('阅读篇目读取失败，请重试。');
      }
      const sets = await res.json();
      if (!Array.isArray(sets)) {
        logger.debug('[useReadingSetsQuery] unexpected sets payload');
        throw new Error('阅读篇目读取失败，请重试。');
      }
      return ReadingPassageSetSchema.array().parse(sets);
    },
    staleTime: local ? 0 : 1000 * 60 * 5, // 5 分钟缓存
  });
}

/** 新闻栏目 SSOT（Gateway / protocol） */
export function useNewsTopicsQuery() {
  const local = usesLocalReview(DEFAULT_USER_ID);
  return useQuery<NewsTopic[]>({
    ...(local && { networkMode: 'always', retry: false }),
    queryKey: QUERY_KEYS.NEWS_TOPICS,
    queryFn: async () => {
      if (local) return localTopics();
      try {
        // 连字符路由在 Hono 客户端类型中缺失，此处为显式边界断言（与此前 as any 等价）。
        const readingApi = apiClient.api.reading as unknown as {
          'news-topics': { $get: () => Promise<Response> };
        };
        const res = await readingApi['news-topics'].$get();
        if (res.ok) {
          const topics = await res.json();
          if (Array.isArray(topics) && topics.length > 0) return topics as NewsTopic[];
        }
      } catch (e) {
        logger.debug('[useNewsTopicsQuery] fallback to protocol NEWS_TOPICS', e);
      }
      const { NEWS_TOPICS } = await import('@lexdistill/protocol');
      return [...NEWS_TOPICS];
    },
    staleTime: 1000 * 60 * 30,
  });
}

export function useGenerateReadingSetMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  // An unconfirmed save is safe to repeat only with its original id and inputs.
  const pending = useRef<DesktopReadingTemplate | null>(null);

  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (payload: {
      origin?: 'ai' | 'news';
      difficulty?: number;
      language?: 'JA' | 'EN' | 'KO';
      topic?: string;
    }) => {
      const language = payload.language ?? 'EN';
      const difficulty = payload.difficulty ?? 2;
      const topic = payload.topic ?? readingTopics[language];
      if (local && (payload.origin ?? 'ai') === 'ai') {
        const last = pending.current;
        const same = last && last.language === language.toLowerCase() &&
          last.difficulty === difficulty && last.topic === topic.trim();
        const request = same ? last : desktopReadingTemplate({language, difficulty, topic});
        pending.current = request;
        const saved = await localGenerateReading(request);
        if (pending.current === request) pending.current = null;
        return saved;
      }
      const res = await apiClient.api.reading.generate[':userId'].$post({
        param: { userId },
        json: {
          origin: payload.origin || 'ai',
          difficulty, language, topic,
        },
      });
      if (res.ok) {
        return ReadingPassageSetSchema.parse(await res.json());
      }
      throw new Error('生成阅读篇目失败');
    },
    onSuccess: set => {
      const key = [...QUERY_KEYS.READING, userId, set.origin, set.language];
      queryClient.setQueryData<ReadingPassageSet[]>(key, rows => [set, ...(rows ?? []).filter(row => row.id !== set.id)]);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.READING, refetchType: 'none' });
    },
  });
}

/** 提交阅读理解答题成绩 (Hono RPC) */
export function useSubmitReadingPracticeMutation(userId: string, set: ReadingPassageSet | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    ...(usesLocalReview(userId) && { networkMode: 'always', retry: false }),
    mutationFn: async (payload: SubmitReadingPractice) => {
      if (usesLocalReview(userId)) {
        if (!set) throw new Error('请选择阅读篇目。');
        return localSubmitReading(set, payload);
      }
      const res = await apiClient.api.reading.practice[':userId'].$post({ param: { userId }, json: payload });
      if (!res.ok) throw new Error('提交阅读成绩失败，请检查篇目和作答轮次。');
      const receipt: unknown = await res.json();
      if (!receipt || typeof receipt !== 'object' || !('success' in receipt)) throw new Error('阅读成绩回执不完整。');
      const { success, ...data } = receipt;
      const parsed = ReadingReceiptSchema.safeParse(data);
      if (success !== true || !parsed.success || parsed.data.setId !== payload.setId || parsed.data.round !== payload.round ||
          JSON.stringify(parsed.data.answers) !== JSON.stringify(payload.answers)) {
        throw new Error('阅读成绩回执与本轮作答不符。');
      }
      return parsed.data;
    },
    onSuccess: receipt => {
      queryClient.setQueriesData<ReadingPassageSet[]>({ queryKey: [...QUERY_KEYS.READING, userId] },
        rows => rows?.map(set => set.id === receipt.setId ? { ...set, lastAttempt: receipt } : set));
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.READING, userId] });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.ASSESSMENT, userId, set?.language.toLowerCase(), 'history'] });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
    },
  });
}

export function useReadingReviewMutation(userId: string, set: ReadingPassageSet) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    ...(usesLocalReview(userId) && { networkMode: 'always' }),
    mutationFn: async (input: SubmitReadingReview) => {
      if (usesLocalReview(userId)) return localReviewReading(set, input);
      const response = await apiClient.api.reading.review[':userId'].$post({ param: { userId }, json: input });
      if (!response.ok) throw new Error('复测未保存，请刷新篇目后重试。');
      const review = ReadingReviewSchema.parse(await response.json());
      if (review.setId !== input.setId || review.round !== input.round || review.result?.answer !== input.answer) {
        throw new Error('复测回执与提交不一致。');
      }
      return review;
    },
    onSuccess: review => {
      void client.invalidateQueries({ queryKey: [...QUERY_KEYS.ASSESSMENT, userId, set?.language.toLowerCase(), 'history'] });
      client.setQueriesData<ReadingPassageSet[]>({ queryKey: [...QUERY_KEYS.READING, userId] },
        rows => rows?.map(set => set.id === review.setId && set.review?.round === review.round
          ? { ...set, review: { ...review, due: false } } : set));
    },
  });
}

export type WritingPromptItem = import('../models/practice.js').SubjectiveExercise;

export function isWritingPrompt(value: unknown): value is WritingPromptItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<WritingPromptItem>;
  return [item.id, item.chinesePrompt, item.testedSkillId].every(field => typeof field === 'string' && field.trim())
    && [item.category, item.contextHint, item.standardAnswer, item.grammarFocus].every(field => typeof field === 'string');
}

export type DictationChallengeItem = {
  id: string;
  sourceLesson: string;
  speaker: string;
  fullJapanese: string;
  chinese: string;
  blankPrompt: string;
  clozeDisplay: string;
  targetWord: string;
  furiganaHint: string;
  categoryTag: string;
  testedSkillId: string;
  grammarExplanation: string;
};

/** 默认桌面使用本机模板生成写作题干。 */
export function useGenerateWritingPromptsMutation(userId: string) {
  const language = normalizeTrackLanguage(useUserProfileStore(s => s.profile.targetLanguage));
  const local = usesLocalReview(userId);
  const localContent = useLocalContent();
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (payload: {
      genre?: string;
      difficulty?: number;
      count?: number;
      skillIds?: string[];
      collect?: boolean;
    }) => {
      if (local) {
        const data = await localContent({
          kind: 'writing',
          language,
          genre: payload.genre || 'translation',
          difficulty: payload.difficulty || 3,
          count: payload.count || 3,
          skillId: payload.skillIds?.[0],
          collect: payload.collect ?? true,
        });
        if (!data.writingPrompts) throw new Error('没有可用的写作题干。');
        return { prompts: data.writingPrompts, collected: !!data.collectionId };
      }
      const res = await apiClient.api.learning.content[':userId'].$post({
        param: { userId },
        json: {
          action: 'generate_writing_prompt',
          genre: payload.genre || 'translation',
          difficulty: payload.difficulty || 3,
          count: payload.count || 3,
          skillIds: payload.skillIds,
          collect: payload.collect ?? true,
          language,
        },
      });
      if (!res.ok) throw new Error('生成写作题干失败');
      const data = (await res.json()) as {
        writingPrompts?: WritingPromptItem[];
        questions?: Array<{
          id: string;
          prompt: string;
          content: string;
          correctAnswer: string;
          explanation: string;
          testedSkillId: string;
        }>;
        collectionId?: string;
      };
      const prompts = data.writingPrompts ?? (data.questions ?? []).map((q) => ({
        id: q.id,
        category: 'AI 写作题干',
        chinesePrompt: q.prompt || q.content,
        contextHint: q.explanation,
        testedSkillId: q.testedSkillId,
        standardAnswer: q.correctAnswer,
        grammarFocus: q.explanation,
      }));
      if (!Array.isArray(prompts) || !prompts.length || !prompts.every(isWritingPrompt)
        || new Set(prompts.map(p => p.id)).size !== prompts.length) {
        throw new Error('没有可用的写作题干，请检查题库后重试。');
      }
      return { prompts, collected: typeof data.collectionId === 'string' && !!data.collectionId.trim() };
    },
  });
}

export function useGenerateDictationMutation(userId = DEFAULT_USER_ID) {
  const language = normalizeTrackLanguage(useUserProfileStore(s => s.profile.targetLanguage));
  const local = usesLocalReview(userId);
  const localContent = useLocalContent();
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (payload?: { count?: number; skillIds?: string[] }) => {
      if (local) {
        const data = await localContent({
          kind: 'dictation',
          language,
          count: payload?.count || 4,
          skillId: payload?.skillIds?.[0],
          difficulty: 2,
          collect: true,
        });
        if (!data.dictationItems) throw new Error('听写题为空');
        return data.dictationItems;
      }
      const res = await apiClient.api.learning.content[':userId'].$post({
        param: { userId },
        json: {
          action: 'generate_quiz',
          format: 'LISTENING_DICTATION',
          count: payload?.count || 4,
          skillIds: payload?.skillIds,
          collect: true,
          language,
        },
      });
      if (!res.ok) throw new Error('生成听写题失败');
      const data = (await res.json()) as { dictationItems?: DictationChallengeItem[] };
      if (!data.dictationItems?.length) throw new Error('听写题为空');
      return data.dictationItems;
    },
  });
}

/** 卡片模板包（统一交换格式；与 learner-core AnkiCardFormat 同形，Web 侧本地声明避免打包 Node 侧）。 */
