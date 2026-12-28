import { localMistakes, localQuestions, retryMistake, saveQuestions, type RetrySnapshot } from '../platform/notebook.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { localAddCards, localCards, localGrade, localMarkCardStudied, usesLocalReview } from '../platform/local-review.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { logger } from '@lexdistill/shared';
import type { FsrsState } from '@lexdistill/learner-core';
import type { CardReviewRating } from '@lexdistill/protocol';
import { GeneratedQuestionSchema, toUiQuizType } from '@lexdistill/protocol';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import type {
  MistakeNotebookItem,
  QuizQuestionItem,
  StudyCardItem,
} from '../models/learning.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import { readVocabularyResponse } from './vocabulary.js';

/** P1-2 拆分：卡片 / 错题 / 题库组（自 原聚合层 逐行平移，仅改 import）。 */

/** Gateway 行 JSON 的防御性读取（缺字段/类型漂移时回退展示默认值，永不抛）。 */
function rowStr(row: Record<string, unknown>, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function rowNum(row: Record<string, unknown>, key: string, fallback: number): number {
  const value = row[key];
  return typeof value === 'number' ? value : fallback;
}

function nthStr(value: unknown, index: number, fallback = ''): string {
  const item = Array.isArray(value) ? value[index] : undefined;
  return typeof item === 'string' && item ? item : fallback;
}

export function studyCardFromRow(c: Record<string, unknown>): StudyCardItem {
  const fsrs = (c.fsrs ?? {}) as Record<string, unknown>;
  const fsrsState = rowStr(fsrs, 'state');
  return {
    id: rowStr(c, 'id'),
    type: (c.type === 'GRAMMAR'
      ? 'GRAMMAR'
      : c.type === 'CONFUSION_PAIR'
        ? 'CONFUSION'
        : c.type === 'SENTENCE'
          ? 'SENTENCE'
          : 'VOCAB') as StudyCardItem['type'],
    frontWord: rowStr(c, 'front'),
    reading: rowStr(c, 'phonetic'),
    tag: nthStr(c.tags, 0, '核心词汇'),
    pos: rowStr(c, 'partOfSpeech', '词汇'),
    backMeaning: rowStr(c, 'back'),
    exampleJp: Array.isArray(c.examples) && typeof c.examples[0]?.text === 'string' ? c.examples[0].text : '',
    exampleHighlight: rowStr(c, 'exampleHighlight') || rowStr(c, 'front'),
    exampleZh: Array.isArray(c.examples) && typeof c.examples[0]?.translation === 'string' ? c.examples[0].translation : '',
    stability: rowNum(fsrs, 'stability', 1.0),
    reps: rowNum(fsrs, 'reps', 0),
    difficulty: rowNum(fsrs, 'difficulty', 5.0),
    lapses: rowNum(fsrs, 'lapses', 0),
    state:
      fsrsState === 'LEARNING' ||
      fsrsState === 'REVIEW' ||
      fsrsState === 'RELEARNING'
        ? fsrsState
        : 'NEW',
    ...(rowStr(fsrs, 'lastReviewedAt')
      ? { lastReviewedAt: rowStr(fsrs, 'lastReviewedAt') }
      : {}),
    ...(rowStr(fsrs, 'dueAt') ? { dueAt: rowStr(fsrs, 'dueAt') } : {}),
    ...(rowStr(c, 'studiedAt') ? { studiedAt: rowStr(c, 'studiedAt') } : {}),
    ...(rowStr(c, 'sourceEntryId') ? { sourceEntryId: rowStr(c, 'sourceEntryId') } : {}),
    ...(rowStr(c, 'vocabularyId') ? { vocabularyId: rowStr(c, 'vocabularyId') } : {}),
  };
}

export function useCardsQuery(userIdOverride?: string, langOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const profileLang = useUserProfileStore((s) => s.profile.targetLanguage);
  const targetLanguage = normalizeTrackLanguage(langOverride || profileLang);

  return useQuery<StudyCardItem[]>({
    queryKey: [...QUERY_KEYS.CARDS, userId, targetLanguage],
    networkMode: usesLocalReview(userId) ? 'always' : 'online',
    queryFn: async () => {
      if (usesLocalReview(userId)) {
        return (await localCards(targetLanguage, false)).cards.map(studyCardFromRow);
      }
      const url = `${GATEWAY_BASE_URL}/api/cards/${userId}?lang=${targetLanguage}`;
      let res: Response;
      try {
        res = await fetch(url);
      } catch (e) {
        logger.debug('[useCardsQuery] failed to load cards', e);
        throw new Error('生词闪卡读取失败，请重试。');
      }
      if (!res.ok) {
        logger.debug('[useCardsQuery] cards request failed', res.status);
        throw new Error('生词闪卡读取失败，请重试。');
      }
      const list = (await res.json()) as unknown;
      if (Array.isArray(list)) {
        return (list as Array<Record<string, unknown>>).map(studyCardFromRow);
      }
      logger.debug('[useCardsQuery] unexpected cards payload');
      throw new Error('生词闪卡读取失败，请重试。');
    },
    staleTime: 1000 * 60 * 5,
  });
}

type NewCard = StudyCardItem & { language?: TrackLanguage };

/** 默认桌面档案按批写入，其余入口沿用 HTTP。 */
export function useAddCardsMutation(userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const queryClient = useQueryClient();
  const profileLanguage = normalizeTrackLanguage(useUserProfileStore(state => state.profile.targetLanguage));
  const local = usesLocalReview(userId);
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (cards: NewCard[]) => {
      const language = cards[0]?.language ?? profileLanguage;
      if (cards.some(card => (card.language ?? profileLanguage) !== language)) {
        throw new Error('请按语种分别加入复习。');
      }
      const payload = cards.map((c) => ({
        id: c.id,
        type: c.type === 'VOCAB' ? 'VOCABULARY' as const : c.type === 'CONFUSION' ? 'CONFUSION_PAIR' as const : c.type,
        front: c.frontWord,
        back: c.backMeaning,
        ...(c.reading ? { phonetic: c.reading } : {}),
        ...(c.sourceEntryId ? { sourceEntryId: c.sourceEntryId } : {}),
        ...(c.vocabularyId ? { vocabularyId: c.vocabularyId } : {}),
        partOfSpeech: c.pos,
        examples: c.exampleJp ? [{ text: c.exampleJp, ...(c.exampleZh ? { translation: c.exampleZh } : {}) }] : [],
        tags: [c.tag].filter(Boolean),
      }));
      if (local) {
        await localAddCards(language, payload);
      } else {
        const response = await apiClient.api.cards[':userId'].$post({
          param: { userId },
          json: payload.map(card => ({ ...card, userId, language })),
        });
        await readVocabularyResponse(response);
      }
      return cards;
    },
    onSuccess: async cards => {
      const language = cards[0]?.language ?? profileLanguage;
      const keys = [QUERY_KEYS.CARDS, QUERY_KEYS.VOCABULARY, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.WORDLISTS, QUERY_KEYS.LEARNING_ANALYSIS,
        ...(local ? [['desktop', 'local-review', language]] : [])];
      await Promise.all(keys.map(queryKey => queryClient.invalidateQueries({ queryKey })));
    },
  });
}

/** 复习单张卡片：提交评分与卡片原到期时间，排程以服务端回执为准 */
export function useUpdateCardMutation(userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const queryClient = useQueryClient();
  const profileLang = useUserProfileStore((s) => s.profile.targetLanguage);
  const targetLanguage = normalizeTrackLanguage(profileLang);

  return useMutation({
    networkMode: usesLocalReview(userId) ? 'always' : 'online',
    mutationFn: async (patch: { id: string; rating: CardReviewRating; expectedDueAt: string | undefined; expectedReps: number }) => {
      if (!patch.expectedDueAt) throw new Error('卡片缺少到期时间，请刷新后重试。');
      if (usesLocalReview(userId)) {
        const nextFsrs = await localGrade(patch.id, patch.rating, patch.expectedDueAt, patch.expectedReps);
        return { id: patch.id, rating: patch.rating, nextFsrs };
      }
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/cards/${encodeURIComponent(userId)}/${encodeURIComponent(patch.id)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rating: patch.rating, expectedDueAt: patch.expectedDueAt }),
        }
      );
      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        nextFsrs?: FsrsState;
        error?: { userMessage?: string };
      } | null;
      if (!res.ok || !body?.success || !body.nextFsrs) {
        throw new Error(body?.error?.userMessage ?? '保存闪卡复习状态失败，请稍后重试。');
      }
      return { id: patch.id, rating: patch.rating, nextFsrs: body.nextFsrs };
    },
    onSuccess: (patch) => {
      queryClient.setQueryData<StudyCardItem[]>([
        ...QUERY_KEYS.CARDS,
        userId,
        targetLanguage,
      ], (prev = []) =>
        prev.map((c) =>
          c.id === patch.id
            ? {
                ...c,
                stability: patch.nextFsrs.stability,
                reps: patch.nextFsrs.reps,
                difficulty: patch.nextFsrs.difficulty,
                lapses: patch.nextFsrs.lapses,
                state: patch.nextFsrs.state,
                ...(patch.nextFsrs.lastReviewedAt
                  ? { lastReviewedAt: patch.nextFsrs.lastReviewedAt }
                  : {}),
                dueAt: patch.nextFsrs.dueAt,
              }
            : c
        )
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.CARDS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
    },
  });
}

/** 教材生词 → StudyCardItem */
export function vocabToStudyCard(
  vocab: { id?: string; language?: TrackLanguage; front: string; back: string; category: string; prompt: string },
  idx = 0
): NewCard {
  return {
    ...(vocab.language ? { language: vocab.language } : {}),
    id: vocab.id ?? `card_tb_${Date.now()}_${idx}`,
    type: 'VOCAB',
    frontWord: vocab.front,
    reading: '',
    tag: '教材生词',
    pos: '生词',
    backMeaning: vocab.back,
    exampleJp: vocab.prompt,
    exampleHighlight: vocab.front,
    exampleZh: '',
    stability: 1.0,
    reps: 0,
  };
}

function useNotebookScope(userIdOverride?: string, langOverride?: string) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = userIdOverride || profile.userId || DEFAULT_USER_ID;
  const targetLanguage = normalizeTrackLanguage(langOverride?.toLowerCase() || profile.targetLanguage);
  return { userId, targetLanguage, local: usesLocalReview(userId) };
}

export function useMistakesQuery(userIdOverride?: string, langOverride?: string) {
  const { userId, targetLanguage, local } = useNotebookScope(userIdOverride, langOverride);

  return useQuery<MistakeNotebookItem[]>({
    ...(local ? curriculumOptions : {}),
    queryKey: [...QUERY_KEYS.MISTAKES, userId, targetLanguage],
    queryFn: async () => {
      if (local) return localMistakes(targetLanguage);
      const url = `${GATEWAY_BASE_URL}/api/mistakes/${userId}?lang=${targetLanguage}`;
      let res: Response;
      try {
        res = await fetch(url);
      } catch (e) {
        logger.debug('[useMistakesQuery] failed to load mistakes', e);
        throw new Error('错题本读取失败，请重试。');
      }
      if (!res.ok) {
        logger.debug('[useMistakesQuery] mistakes request failed', res.status);
        throw new Error('错题本读取失败，请重试。');
      }
      const list = (await res.json()) as unknown;
      if (!Array.isArray(list)) {
        logger.debug('[useMistakesQuery] unexpected mistakes payload');
        throw new Error('错题本读取失败，请重试。');
      }
      return (list as Array<Record<string, unknown>>).map((m) => {
              const question = (m.question ?? {}) as Record<string, unknown>;
              const grading = (m.lastGrading ?? {}) as Record<string, unknown>;
              return {
                id: rowStr(m, 'id'),
                categoryTag: rowStr(question, 'category', '薄弱项攻坚'),
                prompt: rowStr(question, 'prompt', '请根据要求作答'),
                sentence: rowStr(question, 'content'),
                userWrongAnswer: rowStr(m, 'lastUserSubmission'),
                correctAnswer: rowStr(grading, 'correctAnswer') || rowStr(question, 'correctAnswer'),
                testedSkillId: rowStr(question, 'testedSkillId'),
                reviewNote: rowStr(grading, 'explanation') || rowStr(question, 'explanation'),
                consecutiveCorrect: rowNum(m, 'consecutiveCorrect', 0),
                isResolved: Boolean(m.isResolved),
              };
            });
    },
    staleTime: 1000 * 60 * 1,
  });
}

/** 错题两连对攻克状态更新 */
export function useUpdateMistakeMutation(userIdOverride?: string, langOverride?: string) {
  const queryClient = useQueryClient();
  const { userId, targetLanguage, local } = useNotebookScope(userIdOverride, langOverride);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload: { mistakeId: string; isCorrect: boolean; snapshot?: RetrySnapshot }) => {
      if (local) return retryMistake(targetLanguage, payload.mistakeId, payload.snapshot);
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/mistakes/${encodeURIComponent(userId)}/retry/${encodeURIComponent(payload.mistakeId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isCorrect: payload.isCorrect }),
        }
      );
      const result = (await response.json()) as {
        success?: boolean;
        message?: string;
        error?: { userMessage?: string };
        mistakeId?: string;
        consecutiveCorrect?: number;
        isResolved?: boolean;
      };
      if (!response.ok || !result.success) {
        throw new Error(
          result.error?.userMessage || result.message || '更新错题订正状态失败，请稍后重试。'
        );
      }
      return {
        mistakeId: payload.mistakeId,
        isCorrect: payload.isCorrect,
        consecutiveCorrect: result.consecutiveCorrect ?? 0,
        isResolved: Boolean(result.isResolved),
      };
    },
    onError: () => {
      if (local) void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.MISTAKES, userId, targetLanguage] });
    },
    onSuccess: (result) => {
      const { mistakeId, consecutiveCorrect, isResolved } = result;
      queryClient.setQueryData<MistakeNotebookItem[]>([
        ...QUERY_KEYS.MISTAKES,
        userId,
        targetLanguage,
      ], (prev = []) =>
        prev.map((m) => {
          if (m.id !== mistakeId) return m;
          return {
            ...m,
            ...("retryCount" in result ? { retryCount: result.retryCount } : {}),
            consecutiveCorrect,
            isResolved,
          };
        })
      );
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
    },
  });
}

function questionItems(dynamicQuestions: Record<string, unknown>[]): QuizQuestionItem[] {
  return dynamicQuestions.filter(q =>
    ['MULTIPLE_CHOICE', 'FILL_IN_BLANK', 'SENTENCE_REORDER', 'CHOICE', 'FILL_BLANK', 'REORDER'].includes(rowStr(q, 'type'))
  ).map((q) => {
    const optionList = Array.isArray(q.options)
      ? q.options.map((opt: unknown, i: number) => {
          if (typeof opt === 'string') {
            return { key: String.fromCharCode(65 + i), text: opt };
          }
          const obj = (opt ?? {}) as Record<string, unknown>;
          return {
            ...(typeof opt === 'object' && opt !== null ? opt : {}),
            key: rowStr(obj, 'key', String.fromCharCode(65 + i)),
            text: rowStr(obj, 'text'),
          };
        })
      : undefined;
    const chunkList: string[] | undefined = Array.isArray(q.chunks) ? q.chunks
      : toUiQuizType(rowStr(q, 'type')) === 'REORDER' ? rowStr(q, 'content').split(/\s+/).filter(Boolean) : undefined;
    const reading = GeneratedQuestionSchema.shape.reading.safeParse(q.reading);
    return {
      id: rowStr(q, 'id'),
      type: toUiQuizType(rowStr(q, 'type') || 'MULTIPLE_CHOICE'),
      category: rowStr(q, 'category') || 'AI 靶向攻坚',
      prompt: rowStr(q, 'prompt') || '选择最恰当的选项：',
      content: rowStr(q, 'content'),
      ...(optionList ? { options: optionList } : {}),
      ...(chunkList ? { chunks: chunkList } : {}),
      ...(reading.success && reading.data ? { reading: reading.data } : {}),
      correctAnswer: rowStr(q, 'correctAnswer'),
      explanation: rowStr(q, 'explanation'),
      testedSkill:
        rowStr(q, 'testedSkillId') || rowStr(q, 'testedSkill') || 'adaptive_skill',
    };
  });
}


export function useQuestionsQuery(userIdOverride?: string, langOverride?: string) {
  const { userId, targetLanguage, local } = useNotebookScope(userIdOverride, langOverride);

  return useQuery<QuizQuestionItem[]>({
    ...(local ? curriculumOptions : {}),
    queryKey: [...QUERY_KEYS.QUESTIONS, userId, targetLanguage],
    queryFn: async () => {
      if (local) return questionItems(await localQuestions(targetLanguage));
      try {
        const url = `${GATEWAY_BASE_URL}/api/questions/${userId}?lang=${targetLanguage}`;
        const res = await fetch(url);
        if (res.ok) {
          const dynamicQuestions = (await res.json()) as unknown;
          if (Array.isArray(dynamicQuestions)) {
            return questionItems(dynamicQuestions);
          }
        }
      } catch (e) {
        logger.debug('[useQuestionsQuery] failed to load questions', e);
        throw e;
      }
      throw new Error('题库读取失败，请重试。');
    },
    staleTime: 1000 * 60 * 5,
  });
}

/** 保存用户指定的课内题目。自适应列表按学习进度重新筛选。 */
export function usePrependQuestionMutation(userIdOverride?: string, langOverride?: string) {
  const queryClient = useQueryClient();
  const { userId, targetLanguage, local } = useNotebookScope(userIdOverride, langOverride);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (input: QuizQuestionItem | QuizQuestionItem[]) => {
      const questions = Array.isArray(input) ? input : [input];
      if (local) return saveQuestions(targetLanguage, questions);
      const response = await apiClient.api.questions[':userId'].$post({
        param: { userId },
        json: questions.map(question => ({
          ...question, userId, language: targetLanguage, testedSkillId: question.testedSkill,
          difficulty: question.difficultyTier ?? 3, createdAt: new Date().toISOString(),
        })),
      });
      if (!response.ok) throw new Error('保存自适应题目失败');
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.QUESTIONS, userId, targetLanguage] });
    },
  });
}

/** 标记讲透（M2 学习门；幂等，成功后失效卡片库）。 */
export function useMarkCardStudiedMutation(language: TrackLanguage, userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const local = usesLocalReview(userId);
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (cardId: string): Promise<{ cardId: string; studiedAt: string }> => {
      if (local) return localMarkCardStudied(language, cardId);
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/cards/${encodeURIComponent(userId)}/${encodeURIComponent(cardId)}/studied`,
        { method: 'POST' }
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof payload === 'object' && payload !== null && 'userMessage' in payload
            ? String((payload as { userMessage: unknown }).userMessage)
            : `标记讲透失败（HTTP ${res.status}）`;
        throw new Error(msg);
      }
      return payload as { cardId: string; studiedAt: string };
    },
    onSuccess: () => {
      if (local) void queryClient.invalidateQueries({ queryKey: ['desktop', 'local-review', language] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.CARDS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.WORDLISTS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.PROFILE, userId, language, 'course-route'] });
    },
    onError: (e) => {
      logger.debug('[useMarkCardStudiedMutation] failed', e);
    },
  });
}
