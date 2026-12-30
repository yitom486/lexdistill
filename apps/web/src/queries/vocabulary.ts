import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { desktopDailyPickSchema } from '@lexdistill/learner-core';
import { usesLocalReview } from '../platform/local-review.js';
import { localCollectVocabulary, localDailyPick, localVocabulary } from '../platform/local-vocabulary.js';
import { DailyPickRequestSchema, desktopVocabularySchema, DailyPickResponseSchema, type DailyPickRequest, type DailyPickResponse, VocabularyEntrySchema, VocabularyScopeSchema, VocabularyCollectionSchema, type VocabularyEntry, type VocabularyScope } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';

const ErrorSchema = z.object({ error: z.object({ userMessage: z.string() }) });
export async function readVocabularyResponse(response: { ok: boolean; json(): Promise<unknown> }): Promise<unknown> {
  const raw: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorSchema.safeParse(raw);
    throw new Error(parsed.success ? parsed.data.error.userMessage : '词汇操作失败，请重试');
  }
  return raw;
}

async function readLocalVocabulary(language: TrackLanguage, scope: VocabularyScope): Promise<VocabularyEntry[]> {
  const request = VocabularyScopeSchema.safeParse(scope);
  if (!request.success) throw new Error('请选择有效的教材和章节。');
  const report = desktopVocabularySchema(DEFAULT_USER_ID, language, scope)
    .safeParse(await localVocabulary(language, request.data));
  if (!report.success) throw new Error('本机词汇与当前档案、语种或教材范围不符，或返回数据不完整。');
  return report.data;
}

export function useVocabularyQuery(language?: string, scope: VocabularyScope = {}, enabled = true) {
  const profile = useUserProfileStore(state => state.profile);
  const userId = profile.userId || DEFAULT_USER_ID;
  const lang = normalizeTrackLanguage(language || profile.targetLanguage);
  const local = usesLocalReview(userId);
  return useQuery({
    queryKey: [...QUERY_KEYS.VOCABULARY, userId, lang, scope.documentId, scope.chapterId, local ? 'local' : 'gateway'],
    enabled,
    networkMode: local ? 'always' : 'online',
    ...(local ? { retry: false, staleTime: 0, gcTime: 0 } : {}),
    queryFn: async () => {
      if (local) return readLocalVocabulary(lang, scope);
      const query = new URLSearchParams({ lang });
      if (scope.documentId) query.set('documentId', scope.documentId);
      if (scope.chapterId) query.set('chapterId', scope.chapterId);
      const raw = await readVocabularyResponse(await fetch(`${GATEWAY_BASE_URL}/api/vocabulary/${encodeURIComponent(userId)}?${query}`));
      const parsed = z.array(VocabularyEntrySchema).safeParse(raw);
      if (!parsed.success) throw new Error('词汇数据格式不正确，请重新加载');
      return parsed.data;
    },
  });
}
export function useCollectVocabularyMutation(language?: string) {
  const client = useQueryClient();
  const profile = useUserProfileStore(state => state.profile);
  const userId = profile.userId || DEFAULT_USER_ID;
  const lang = normalizeTrackLanguage(language || profile.targetLanguage);
  const local = usesLocalReview(userId);
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async ({ vocabularyId, ...scope }: VocabularyScope & { vocabularyId: string }) => {
      if (local) return localCollectVocabulary(lang, vocabularyId, scope);
      const raw = await readVocabularyResponse(await fetch(`${GATEWAY_BASE_URL}/api/vocabulary/${encodeURIComponent(userId)}/${encodeURIComponent(vocabularyId)}/collect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scope),
      }));
      const parsed = VocabularyCollectionSchema.safeParse(raw);
      if (!parsed.success) throw new Error('收藏回执不完整，请重新加载确认');
      return parsed.data;
    },
    onSuccess: async ({ card }) => {
      const keys = [QUERY_KEYS.VOCABULARY, QUERY_KEYS.CARDS, QUERY_KEYS.WORDLISTS, QUERY_KEYS.DAILY_PLAN,
        ...(local ? [['desktop', 'local-review', card.language]] : [])];
      await Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey })));
    },
  });
}

export class BankLockedError extends Error {
  readonly code = 'E_BANK_LOCKED';
  readonly userMessage: string;
  readonly requiredMastery?: number | undefined;
  readonly currentMastery?: number | undefined;

  constructor(userMessage: string, data?: { requiredMastery?: number; currentMastery?: number }) {
    super(userMessage);
    this.name = 'BankLockedError';
    this.userMessage = userMessage;
    this.requiredMastery = data?.requiredMastery;
    this.currentMastery = data?.currentMastery;
  }
}

export type DailyPickParams = DailyPickRequest;

async function readLocalPick(params: DailyPickRequest): Promise<DailyPickResponse> {
  const result = desktopDailyPickSchema(DEFAULT_USER_ID, params).safeParse(await localDailyPick(params));
  if (!result.success) throw new Error('抽词结果与本次请求不一致，请重新加载。');
  const { words, pick, locked } = result.data;
  if (locked) {
    const percent = (n: number) => Math.round(n * 100) + '%';
    throw new BankLockedError(
      `该词库需 ${locked.requiredJlpt} 掌握率 ${percent(locked.requiredMastery)} 解锁，当前 ${percent(locked.currentMastery)}`,
      locked,
    );
  }
  return { words, pick };
}

export type DailyPickResult = DailyPickResponse;

export async function postDailyPick(
  userId: string,
  params: DailyPickParams
): Promise<DailyPickResult> {
  if (usesLocalReview(userId)) {
    const parsed = DailyPickRequestSchema.safeParse(params);
    if (!parsed.success) throw new Error('请选择有效的词库、数量与出词方式。');
    return readLocalPick(parsed.data);
  }
  const res = await fetch(`${GATEWAY_BASE_URL}/api/vocabulary/${encodeURIComponent(userId)}/daily-pick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  const raw: unknown = await res.json().catch(() => null);

  if (res.status === 409) {
    const errorData = (raw as {
      error?: {
        code?: string;
        userMessage?: string;
      };
      data?: {
        requiredMastery?: number;
        currentMastery?: number;
      };
    }) ?? {};
    const userMessage = errorData.error?.userMessage || '该词库已锁定';
    throw new BankLockedError(userMessage, errorData.data);
  }

  if (!res.ok) {
    const parsed = ErrorSchema.safeParse(raw);
    throw new Error(parsed.success ? parsed.data.error.userMessage : '抽取词汇失败，请重试');
  }

  const parsed = DailyPickResponseSchema.safeParse(raw);
  if (!parsed.success || (!params.courseUnitId && parsed.data.pick.bankId !== params.bankId)
    || (params.lang === 'ja') !== (parsed.data.pick.unlockedJlptMax !== null)
    || (params.lang !== 'ja' && parsed.data.words.some(w => w.jlpt !== undefined))
    || parsed.data.pick.returned !== parsed.data.words.length || parsed.data.pick.requested !== params.count) {
    throw new Error('抽词结果与本次请求不一致，请重新加载。');
  }
  return parsed.data;
}

export function useDailyPickMutation(userIdOverride?: string) {
  const profileUserId = useUserProfileStore((state) => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  return useMutation({
    networkMode: usesLocalReview(userId) ? 'always' : 'online',
    retry: false,
    mutationFn: (params: DailyPickParams) => postDailyPick(userId, params),
  });
}

type UsageSource = Pick<VocabularyEntry['sources'][number], 'contextNote' | 'usage'>;

/** 用法去重列表（单一事实源）：全局词详情与 AI 面板共用，教材行另按 gloss＋例句组装。 */
export function getWordUsageList(sources: readonly UsageSource[]): string[] {
  return [...new Set(sources.flatMap(source => [source.contextNote, source.usage].filter((text): text is string => !!text)))];
}

export interface CardVocabularyMatch {
  vocabularyId?: string | undefined;
  entryId?: string | undefined;
  surface: string;
  reading?: string | undefined;
}

/**
 * 已关联卡只按词汇 ID 查找。词典 ID 可能与词汇 ID 不同，回退时只接受唯一匹配。
 * 调用方传 surface 兜底合成时 collected 保持透传（需调用方自定），本函数只做查找。
 */
export function selectVocabularyForCard(
  list: readonly VocabularyEntry[],
  match: CardVocabularyMatch,
): VocabularyEntry | undefined {
  if (match.vocabularyId) return list.find(v => v.id === match.vocabularyId);
  const exact = match.entryId && list.find(v => v.id === match.entryId);
  if (exact) return exact;
  const candidates = list.filter(v => v.word === match.surface &&
    (match.reading === undefined || v.reading === match.reading));
  return candidates.length === 1 ? candidates[0] : undefined;
}
