import { z } from 'zod';
import {
  CardTypeSchema,
  FlashcardSchema,
  TargetLanguageSchema,
  type TargetLanguageCode,
} from '@lexdistill/protocol';
import { BusinessError, err, normalizeTrackLanguage, ok } from '@lexdistill/shared';
import type { FlashcardsRepository } from '../modules/flashcards/ports.js';
import type { LexiconRepository } from '../modules/dictionary/ports.js';
import type { ReviewRepository } from './repositories/review.js';
import type {
  CardDraftStatus,
  ProposeCardDraftInput,
  UpdateCardDraftPatch,
} from '../modules/flashcards/persistence/card-drafts.js';
import type { PreviewCardRequest } from '@lexdistill/flashcards';

import { desktopOwner } from './desktop-owner.js';
export type NativeCards = Pick<
  ReviewRepository,
  'getDueCards' | 'countDueCards' | 'getFlashcard' | 'markCardStudied'
> &
  Pick<LexiconRepository, 'collectDictionaryEntry'> &
  Pick<
    FlashcardsRepository,
    | 'previewCardFormat'
    | 'proposeCardDrafts'
    | 'listCardDrafts'
    | 'updateCardDraft'
    | 'acceptCardDraft'
    | 'dismissCardDraft'
  >;

type Change = { action: 'edit'; patch: UpdateCardDraftPatch } | { action: 'accept' } | { action: 'dismiss' };
type Query =
  | { action: 'list'; language: TargetLanguageCode | undefined; dueOnly: boolean; limit: number }
  | { action: 'count'; language: TargetLanguageCode }
  | { action: 'get' | 'studied'; cardId: string }
  | { action: 'preview'; request: PreviewCardRequest }
  | { action: 'drafts'; language: TargetLanguageCode; status: CardDraftStatus; limit: number }
  | { action: 'propose'; drafts: Omit<ProposeCardDraftInput, 'userId'>[] }
  | { action: 'change'; draftId: string; change: Change }
  | { action: 'collect'; entryId: string; requestId: string };

export type CardRequest = { operation: 'studyCards'; userId: string; query: Query };

const id = z.string().min(1);
const item = z
  .object({
    id,
    userId: id,
    language: TargetLanguageSchema,
    termKey: id,
    headword: id,
    reading: z.string().optional(),
    meanings: z.array(z.string()),
    partOfSpeech: z.string().optional(),
    source: z.enum(['agent', 'ai-enrich', 'import']),
    sourceRef: z.string().optional(),
    kind: z.enum(['word', 'sentence']),
    cardType: CardTypeSchema,
    status: z.enum(['pending', 'accepted', 'dismissed']),
    editedFields: z.array(z.string()),
    flashcardId: id.optional(),
    selectionContextId: id.optional(),
    createdAt: id,
    updatedAt: id,
  })
  .strict()
  .refine((d) => d.userId === desktopOwner && (d.status === 'accepted') === !!d.flashcardId);
const fields = z.record(z.string(), z.string());
const preview = z
  .object({
    format: z
      .object({
        id,
        name: id,
        entryType: z.enum(['term', 'kanji', 'sentence']),
        fields,
        deckName: z.string().optional(),
        modelName: z.string().optional(),
        frontTemplate: z.string(),
        backTemplate: z.string(),
        css: z.string(),
        templateVersion: z.number().int().nonnegative(),
        userModified: z.boolean(),
      })
      .strict(),
    rendered: z.object({ fields, frontHtml: z.string(), backHtml: z.string() }).strict(),
    issues: z.array(z.string()),
  })
  .strict()
  .refine(
    (p) =>
      Object.keys(p.format.fields).length > 0 &&
      Object.keys(p.format.fields).length === Object.keys(p.rendered.fields).length &&
      Object.keys(p.format.fields).every((key) => Object.hasOwn(p.rendered.fields, key))
  );
const card = FlashcardSchema.strict().refine(
  (c) => c.userId === desktopOwner && !!c.id && !!c.language && Number.isFinite(Date.parse(c.fsrs.dueAt))
);
const distinct = (rows: { id: string }[]) => new Set(rows.map((row) => row.id)).size === rows.length;
const invalid = (message: string) => err(new BusinessError('E_INVALID_INPUT', message, 'VALIDATION', false));

function failed(raw: unknown, write = false) {
  const parsed = z
    .object({ error: z.enum(['missing', 'invalid', 'stale', 'not_sent']) })
    .strict()
    .safeParse(raw);
  if (parsed.success) {
    switch (parsed.data.error) {
      case 'missing':
        return err(
          new BusinessError(
            'E_NOT_FOUND',
            '当前档案找不到指定的卡片、草稿、选区或词典条目。',
            'LEARNER_STATE',
            false
          )
        );
      case 'stale':
        return invalid('草稿或卡片已变化，请刷新后核对。');
      case 'invalid':
        return invalid('请检查卡片、模板、语种或草稿内容。');
      case 'not_sent':
        return err(
          new BusinessError(
            'E_CARD_NOT_SENT',
            '请求未发出，请检查桌面连接或减小批量后重试。',
            'DATABASE',
            false
          )
        );
    }
  }
  return write
    ? err(new BusinessError('E_CARD_UNCONFIRMED', '无法确认本次卡片写入，请先刷新核对。', 'DATABASE', false))
    : err(new BusinessError('E_CARD_READ', '无法核对本机卡片数据，请刷新重试。', 'DATABASE'));
}

export function createDesktopCards(send: (input: CardRequest) => Promise<unknown>): NativeCards {
  const dispatch = (userId: string, query: Query) =>
    userId === desktopOwner
      ? send({ operation: 'studyCards', userId, query })
      : Promise.resolve({ error: 'invalid' });
  const receipt = (action: Query['action']) => ({
    operation: z.literal('studyCards'),
    userId: z.literal(desktopOwner),
    action: z.literal(action),
  });
  async function changeDraft(userId: string, draftId: string, change: Change) {
    const id = draftId.trim();
    if (!id) return invalid('请提供草稿编号。');
    const raw = await dispatch(userId, { action: 'change', draftId: id, change });
    const status =
      change.action === 'accept' ? 'accepted' : change.action === 'dismiss' ? 'dismissed' : 'pending';
    const parsed = z
      .object({ ...receipt('change'), draft: item })
      .strict()
      .refine(({ draft }) => draft.id === id && draft.status === status)
      .safeParse(raw);
    return parsed.success ? ok(parsed.data.draft) : failed(raw, true);
  }
  return {
    async getDueCards(userId, limit = 500, options) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500)
        return invalid('每次可读取 1 至 500 张卡片。');
      const language = options?.language ? normalizeTrackLanguage(options.language) : undefined;
      const dueOnly = options?.dueOnly ?? false;
      const raw = await dispatch(userId, { action: 'list', language, limit, dueOnly });
      const result = z
        .object({
          ...receipt('list'),
          language: language ? z.literal(language) : TargetLanguageSchema,
          asOf: z.string().datetime(),
          limit: z.literal(limit),
          dueOnly: z.literal(dueOnly),
          cards: card.array().max(limit),
        })
        .strict()
        .refine(
          (r) =>
            distinct(r.cards) &&
            r.cards.every(
              (c) => c.language === r.language && (!dueOnly || Date.parse(c.fsrs.dueAt) <= Date.parse(r.asOf))
            )
        )
        .safeParse(raw);
      return result.success ? ok(result.data.cards) : failed(raw);
    },
    async getFlashcard(userId, cardId) {
      const raw = await dispatch(userId, { action: 'get', cardId });
      const result = z
        .object({ ...receipt('get'), card })
        .strict()
        .refine((r) => r.card.id === cardId)
        .safeParse(raw);
      return result.success ? ok(result.data.card) : failed(raw);
    },
    async markCardStudied(userId, cardId) {
      const raw = await dispatch(userId, { action: 'studied', cardId });
      const result = z
        .object({
          ...receipt('studied'),
          receipt: z
            .object({
              userId: z.literal(userId),
              language: TargetLanguageSchema,
              cardId: z.literal(cardId),
              studiedAt: id.refine((v) => Number.isFinite(Date.parse(v))),
            })
            .strict(),
        })
        .strict()
        .safeParse(raw);
      return result.success ? ok({ cardId, studiedAt: result.data.receipt.studiedAt }) : failed(raw, true);
    },
    async countDueCards(userId, language) {
      const lang = TargetLanguageSchema.safeParse(language);
      if (!lang.success) return invalid('请检查卡片语种。');
      const raw = await dispatch(userId, { action: 'count', language: lang.data });
      const result = z
        .object({ ...receipt('count'), language: z.literal(language), total: z.number().int().nonnegative() })
        .strict()
        .safeParse(raw);
      return result.success ? ok(result.data.total) : failed(raw);
    },
    async previewCardFormat(request) {
      const raw = await dispatch(desktopOwner, { action: 'preview', request });
      const formatId = request.inlineFormat?.id ?? request.formatId ?? 'study-basic';
      const result = z
        .object({ ...receipt('preview'), preview })
        .strict()
        .refine(
          ({ preview: { format } }) =>
            format.id === formatId &&
            (!request.inlineFormat || (format.userModified && format.templateVersion === 0))
        )
        .safeParse(raw);
      return result.success ? ok(result.data.preview) : failed(raw);
    },
    async listCardDrafts(userId, language, status = 'pending', limit = 50) {
      const lang = TargetLanguageSchema.safeParse(language);
      if (!lang.success) return invalid('请检查草稿语种。');
      const take = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 100) : 50;
      const raw = await dispatch(userId, { action: 'drafts', language: lang.data, status, limit: take });
      const result = z
        .object({
          ...receipt('drafts'),
          language: z.literal(language),
          status: z.literal(status),
          limit: z.literal(take),
          drafts: item.array().max(take),
        })
        .strict()
        .refine(
          (r) => distinct(r.drafts) && r.drafts.every((d) => d.language === language && d.status === status)
        )
        .safeParse(raw);
      return result.success ? ok(result.data.drafts) : failed(raw);
    },
    async proposeCardDrafts(inputs) {
      if (
        !inputs.length ||
        inputs.length > 50 ||
        inputs.some((d) => d.userId !== desktopOwner || !TargetLanguageSchema.safeParse(d.language).success)
      )
        return invalid('请提交同一档案下的 1 至 50 条草稿并核对语种。');
      const drafts = inputs.map(({ userId: _, ...d }) => d);
      const raw = await dispatch(desktopOwner, { action: 'propose', drafts });
      const result = z
        .object({ ...receipt('propose'), drafts: item.array().max(drafts.length) })
        .strict()
        .refine(
          (r) =>
            distinct(r.drafts) &&
            r.drafts.every(
              (row) =>
                row.status === 'pending' &&
                drafts.some(
                  (d) =>
                    d.language === row.language &&
                    d.source === row.source &&
                    (d.kind ?? 'word') === row.kind &&
                    (!d.cardType || d.cardType === row.cardType) &&
                    ((d.sourceRef?.trim().length ?? 0) > 256 ||
                      (d.sourceRef?.trim() || undefined) === row.sourceRef) &&
                    (d.selectionContextId?.trim() || undefined) === row.selectionContextId
                )
            )
        )
        .safeParse(raw);
      return result.success ? ok(result.data.drafts) : failed(raw, true);
    },
    updateCardDraft: (user, id, patch) => changeDraft(user, id, { action: 'edit', patch }),
    dismissCardDraft: (user, id) => changeDraft(user, id, { action: 'dismiss' }),
    async acceptCardDraft(user, id) {
      const saved = await changeDraft(user, id, { action: 'accept' });
      if (!saved.ok) return saved;
      const draft = saved.value;
      return draft.flashcardId ? ok({ draft, cardId: draft.flashcardId }) : failed(undefined, true);
    },
    async collectDictionaryEntry(userId, entryId, requestId = crypto.randomUUID()) {
      const raw = await dispatch(userId, { action: 'collect', entryId, requestId });
      const result = z
        .object({
          ...receipt('collect'),
          requestId: z.literal(requestId),
          result: z.object({ entryId: z.literal(entryId), card, created: z.boolean() }).strict(),
        })
        .strict()
        .refine((r) => r.result.card.type === 'VOCABULARY' && !!r.result.card.vocabularyId)
        .safeParse(raw);
      if (!result.success) return failed(raw, true);
      const { card: collected, created } = result.data.result;
      return ok({ card: collected, created });
    },
  };
}

// The repository is created before the sidecar opens the pipe. Resolve it at
// call time. A native Result (including failure) always ends the operation.
export function cardRoutes(legacy: NativeCards, native: () => NativeCards | undefined): NativeCards {
  const forUser = (id: string) => (id === desktopOwner ? (native() ?? legacy) : legacy);
  return {
    getDueCards: (id, ...args) => forUser(id).getDueCards(id, ...args),
    getFlashcard: (id, card) => forUser(id).getFlashcard(id, card),
    markCardStudied: (id, card) => forUser(id).markCardStudied(id, card),
    countDueCards: (id, language) => forUser(id).countDueCards(id, language),
    collectDictionaryEntry: (id, ...args) => forUser(id).collectDictionaryEntry(id, ...args),
    previewCardFormat: (request) => (native() ?? legacy).previewCardFormat(request),
    listCardDrafts: (id, ...args) => forUser(id.trim()).listCardDrafts(id.trim(), ...args),
    proposeCardDrafts: (inputs) =>
      (inputs.some((d) => d.userId.trim() === desktopOwner)
        ? forUser(desktopOwner)
        : legacy
      ).proposeCardDrafts(inputs),
    updateCardDraft: (id, ...args) => forUser(id.trim()).updateCardDraft(id.trim(), ...args),
    acceptCardDraft: (id, draft) => forUser(id.trim()).acceptCardDraft(id.trim(), draft),
    dismissCardDraft: (id, draft) => forUser(id.trim()).dismissCardDraft(id.trim(), draft),
  };
}
