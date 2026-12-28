import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { CardTypeSchema, TargetLanguageSchema } from '@lexdistill/protocol';
import { localChangeCardDraft, localProposeCardDrafts, localCardDrafts, usesLocalReview } from '../platform/local-review.js';
import { logger } from '@lexdistill/shared';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';

/** 默认桌面档案走本地草稿命令，其他档案与浏览器沿用 Gateway。 */

export interface CardDraftItem {
  id: string;
  language: string;
  termKey: string;
  headword: string;
  reading: string;
  meanings: string[];
  partOfSpeech: string;
  source: string;
  sourceRef: string;
  kind: 'word' | 'sentence';
  cardType: string;
  status: string;
  editedFields: string[];
  createdAt: string;
  updatedAt: string;
}

function rowStr(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function rowStrArray(row: Record<string, unknown>, key: string): string[] {
  const value = row[key];
  if (!Array.isArray(value)) return [];
  return value.filter((m): m is string => typeof m === 'string');
}

function toDraftItem(raw: unknown): CardDraftItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.headword !== 'string') return null;
  return {
    id: row.id,
    language: rowStr(row, 'language'),
    termKey: rowStr(row, 'termKey'),
    headword: row.headword,
    reading: rowStr(row, 'reading'),
    meanings: rowStrArray(row, 'meanings'),
    partOfSpeech: rowStr(row, 'partOfSpeech'),
    source: rowStr(row, 'source'),
    sourceRef: rowStr(row, 'sourceRef'),
    kind: rowStr(row, 'kind') === 'sentence' ? 'sentence' : 'word',
    cardType: rowStr(row, 'cardType'),
    status: rowStr(row, 'status'),
    editedFields: rowStrArray(row, 'editedFields'),
    createdAt: rowStr(row, 'createdAt'),
    updatedAt: rowStr(row, 'updatedAt'),
  };
}

const text = z.string().min(1);
const timestamp = text.refine(value => Number.isFinite(Date.parse(value)));
const pendingDraft = z.object({
  id: text, userId: z.literal(DEFAULT_USER_ID), language: TargetLanguageSchema,
  termKey: text, headword: text, reading: z.string().default(''), meanings: z.array(z.string()),
  partOfSpeech: z.string().default(''), source: text, sourceRef: z.string().default(''),
  kind: z.enum(['word', 'sentence']), cardType: CardTypeSchema, status: z.literal('pending'),
  editedFields: z.array(z.string()), createdAt: timestamp, updatedAt: timestamp,
  flashcardId: z.never().optional(),
});

async function readLocalDrafts(language: TrackLanguage): Promise<CardDraftItem[]> {
  const report = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.literal(language),
    drafts: z.array(pendingDraft).max(50),
  }).safeParse(await localCardDrafts(language));
  if (!report.success || report.data.drafts.some(d => d.language !== language) ||
      new Set(report.data.drafts.map(d => d.id)).size !== report.data.drafts.length) {
    throw new Error('生词草稿与当前档案或语种不符，或返回数据不完整。');
  }
  return report.data.drafts;
}

export function useCardDraftsQuery(userIdOverride?: string, langOverride?: string) {
  const profile = useUserProfileStore(state => state.profile);
  const userId = userIdOverride || profile.userId || DEFAULT_USER_ID;
  const language = normalizeTrackLanguage(langOverride || profile.targetLanguage);
  const local = usesLocalReview(userId);
  return useQuery<CardDraftItem[]>({
    queryKey: [...QUERY_KEYS.DRAFTS, userId, language, local ? 'local' : 'gateway'],
    networkMode: local ? 'always' : 'online',
    ...(local ? { retry: false } : {}),
    queryFn: async () => {
      if (local) return readLocalDrafts(language);
      try {
        const res = await fetch(
          `${GATEWAY_BASE_URL}/api/flashcards/drafts/${encodeURIComponent(userId)}?lang=${language}`
        );
        if (!res.ok) throw new Error('生词草稿读取失败，请重试。');
        const payload: unknown = await res.json().catch(() => null);
        const list =
          typeof payload === 'object' && payload !== null && 'drafts' in payload
            ? (payload as { drafts: unknown }).drafts
            : null;
        if (!Array.isArray(list)) throw new Error('草稿列表不完整，请重试。');
        const out: CardDraftItem[] = [];
        for (const d of list) {
          const item = toDraftItem(d);
          if (!item || (item.language && item.language !== language) || (item.status && item.status !== 'pending') ||
            (d && typeof d === 'object' && 'userId' in d && d.userId !== userId)) {
            throw new Error('草稿与当前档案或语种不符，或返回数据不完整。');
          }
          out.push(item);
        }
        return out;
      } catch (e) {
        logger.debug('[useCardDraftsQuery] failed to load drafts', e);
        throw e instanceof Error ? e : new Error('生词草稿读取失败，请重试。');
      }
    },
    staleTime: local ? 0 : 1000 * 30,
  });
}

type Target = { draftId: string; language: string; expectedUpdatedAt: string };
type Edit = Target & { patch: Partial<Pick<CardDraftItem, 'headword' | 'reading' | 'meanings' | 'partOfSpeech'>> };
const mismatch = '草稿回执与本次操作不符，请刷新草稿列表确认。';
const receipt = pendingDraft.extend({
  status: z.enum(['pending', 'accepted', 'dismissed']),
  flashcardId: text.optional(),
});

async function changeDraft(target: Target | Edit, action: 'edit' | 'accept' | 'dismiss') {
  const result = receipt.safeParse(await localChangeCardDraft({ ...target, action }));
  const status = { edit: 'pending', accept: 'accepted', dismiss: 'dismissed' }[action];
  if (!result.success || result.data.id !== target.draftId || result.data.language !== target.language ||
      result.data.status !== status || (action === 'accept') !== !!result.data.flashcardId?.trim() ||
      Date.parse(result.data.updatedAt) <= Date.parse(target.expectedUpdatedAt)) throw new Error(mismatch);
  if ('patch' in target && Object.keys(target.patch).some(field => !result.data.editedFields.includes(field))) {
    throw new Error(mismatch);
  }
  return result.data;
}

async function proposeDrafts(drafts: ProposeDraftVars[]) {
  const result = z.array(pendingDraft).max(drafts.length).safeParse(await localProposeCardDrafts(drafts));
  if (!result.success || new Set(result.data.map(d => d.id)).size !== result.data.length) throw new Error(mismatch);
  const remaining = [...drafts];
  for (const saved of result.data) {
    const index = remaining.findIndex(d => d.language === saved.language && d.source === saved.source &&
      (d.kind ?? 'word') === saved.kind && saved.editedFields.length === 0 &&
      (d.cardType ?? (d.kind === 'sentence' ? 'SENTENCE' : 'VOCABULARY')) === saved.cardType &&
      d.headword.trim().slice(0, d.kind === 'sentence' ? 500 : 64) === saved.headword &&
      (d.sourceRef ?? '').trim().slice(0, 256) === saved.sourceRef &&
      (d.reading ?? '').trim().slice(0, 64) === saved.reading);
    if (index < 0) throw new Error(mismatch);
    remaining.splice(index, 1);
  }
  return result.data;
}

function useDraftWrite(userIdOverride?: string) {
  const userId = useUserProfileStore(state => userIdOverride || state.profile.userId || DEFAULT_USER_ID);
  const local = usesLocalReview(userId);
  const client = useQueryClient();
  const options = { networkMode: local ? 'always' as const : 'online' as const, retry: false };
  const invalidate = async (acceptedLanguage?: string) => {
    const keys = acceptedLanguage ? [
      QUERY_KEYS.DRAFTS, QUERY_KEYS.CARDS, QUERY_KEYS.VOCABULARY, QUERY_KEYS.WORDLISTS,
      QUERY_KEYS.DAILY_PLAN, [...QUERY_KEYS.DICTIONARY, 'encountered'],
      ...(local ? [['desktop', 'local-review', acceptedLanguage]] : []),
    ] : [QUERY_KEYS.DRAFTS];
    await Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey })));
  };
  return { userId, local, options, invalidate };
}

export function useUpdateCardDraftMutation(userIdOverride?: string) {
  const { userId, local, options, invalidate } = useDraftWrite(userIdOverride);
  return useMutation({
    ...options,
    mutationFn: async (vars: Edit): Promise<CardDraftItem> => {
      if (local) return changeDraft(vars, 'edit');
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/flashcards/drafts/${encodeURIComponent(userId)}/${encodeURIComponent(vars.draftId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(vars.patch),
        }
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof payload === 'object' && payload !== null && 'userMessage' in payload
            ? String((payload as { userMessage: unknown }).userMessage)
            : `草稿更新失败（HTTP ${res.status}）`;
        throw new Error(msg);
      }
      const draft =
        typeof payload === 'object' && payload !== null && 'draft' in payload
          ? toDraftItem((payload as { draft: unknown }).draft)
          : null;
      if (!draft) throw new Error('草稿更新返回异常');
      return draft;
    },
    onSuccess: () => invalidate(),
    onError: (e) => logger.debug('[useUpdateCardDraftMutation] failed', e),
  });
}

export function useAcceptCardDraftMutation(userIdOverride?: string) {
  const { userId, local, options, invalidate } = useDraftWrite(userIdOverride);
  return useMutation({
    ...options,
    mutationFn: async (vars: Target): Promise<{ cardId: string }> => {
      if (local) {
        const saved = await changeDraft(vars, 'accept');
        return { cardId: saved.flashcardId! };
      }
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/flashcards/drafts/${encodeURIComponent(userId)}/${encodeURIComponent(vars.draftId)}/accept`,
        { method: 'POST' }
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof payload === 'object' && payload !== null && 'userMessage' in payload
            ? String((payload as { userMessage: unknown }).userMessage)
            : `草稿入库失败（HTTP ${res.status}）`;
        throw new Error(msg);
      }
      const cardId =
        typeof payload === 'object' && payload !== null && 'cardId' in payload
          ? (payload as { cardId: unknown }).cardId
          : null;
      if (typeof cardId !== 'string') throw new Error('草稿入库返回异常');
      return { cardId };
    },
    onSuccess: (_, vars) => invalidate(vars.language),
    onError: (e) => logger.debug('[useAcceptCardDraftMutation] failed', e),
  });
}

export function useDismissCardDraftMutation(userIdOverride?: string) {
  const { userId, local, options, invalidate } = useDraftWrite(userIdOverride);
  return useMutation({
    ...options,
    mutationFn: async (vars: Target): Promise<void> => {
      if (local) {
        await changeDraft(vars, 'dismiss');
        return;
      }
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/flashcards/drafts/${encodeURIComponent(userId)}/${encodeURIComponent(vars.draftId)}/dismiss`,
        { method: 'POST' }
      );
      if (!res.ok) {
        const payload: unknown = await res.json().catch(() => null);
        const msg =
          typeof payload === 'object' && payload !== null && 'userMessage' in payload
            ? String((payload as { userMessage: unknown }).userMessage)
            : `草稿驳回失败（HTTP ${res.status}）`;
        throw new Error(msg);
      }
    },
    onSuccess: () => invalidate(),
    onError: (e) => logger.debug('[useDismissCardDraftMutation] failed', e),
  });
}

export interface ProposeDraftVars {
  language: string;
  headword: string;
  reading?: string;
  meanings: string[];
  partOfSpeech?: string;
  source: 'ai-enrich' | 'agent' | 'import';
  sourceRef?: string;
  kind?: 'word' | 'sentence';
  cardType?: 'VOCABULARY' | 'GRAMMAR' | 'CONFUSION_PAIR' | 'SENTENCE';
}

/** 提议草稿（课文收句子/助手整理用；幂等去重，重复返回空数组）。 */
export function useProposeCardDraftMutation(userIdOverride?: string) {
  const { userId, local, options, invalidate } = useDraftWrite(userIdOverride);
  return useMutation({
    ...options,
    mutationFn: async (vars: { drafts: ProposeDraftVars[] }): Promise<CardDraftItem[]> => {
      if (local) return proposeDrafts(vars.drafts);
      const drafts = vars.drafts.map(d => ({ ...d, userId }));
      const res = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/drafts/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drafts }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof payload === 'object' && payload !== null && 'userMessage' in payload
            ? String((payload as { userMessage: unknown }).userMessage)
            : `草稿提议失败（HTTP ${res.status}）`;
        throw new Error(msg);
      }
      const list =
        typeof payload === 'object' && payload !== null && 'drafts' in payload
          ? (payload as { drafts: unknown }).drafts
          : null;
      if (!Array.isArray(list)) return [];
      const out: CardDraftItem[] = [];
      for (const d of list) {
        const item = toDraftItem(d);
        if (item) out.push(item);
      }
      return out;
    },
    onSuccess: () => invalidate(),
    onError: (e) => logger.debug('[useProposeCardDraftMutation] failed', e),
  });
}
