import { z } from 'zod';
import { FlashcardSchema } from './card.js';
import { VocabularyLearningContentSchema } from '@lexdistill/document-model';
import { JlptLevelSchema } from './profile.js';

export const VocabularyScopeSchema = z.object({
  documentId: z.string().min(1).optional(),
  chapterId: z.string().min(1).optional(),
}).refine(value => !value.chapterId || !!value.documentId, '指定章节时必须同时指定教材');
export type VocabularyScope = z.infer<typeof VocabularyScopeSchema>;

export const VocabularyExplanationTargetSchema = z.union([
  z.object({ vocabularyId: z.string().min(1), language: z.enum(['ja', 'en', 'ko']) }).strict(),
  z.object({ textbookVocabularyId: z.string().min(1) }).strict(),
]);
export type VocabularyExplanationTarget = z.infer<typeof VocabularyExplanationTargetSchema>;

const ExampleSchema = z.object({ text: z.string(), translation: z.string().optional() });
export const VocabularyEntrySchema = z.object({
  id: z.string(), word: z.string(), reading: z.string(), language: z.enum(['ja', 'en', 'ko']),
  meaning: z.string(), level: z.string().nullable(), collected: z.boolean(), cardId: z.string().optional(),
  learning: VocabularyLearningContentSchema.optional(),
  sources: z.array(z.object({
    documentId: z.string(), chapterId: z.string(), bookTitle: z.string(), chapterTitle: z.string(),
    meaning: z.string(), partOfSpeech: z.string().optional(), examples: z.array(ExampleSchema),
    usage: z.string().optional(), contextNote: z.string().optional(), source: z.enum(['TEXTBOOK', 'AI']).optional(),
    textbookVocabularyId: z.string().optional(),
    learning: VocabularyLearningContentSchema.optional().catch(undefined),
  })),
});
export type VocabularyEntry = z.infer<typeof VocabularyEntrySchema>;
export const VocabularyCollectionSchema = z.object({ card: FlashcardSchema, created: z.boolean() });
export type VocabularyCollection = z.infer<typeof VocabularyCollectionSchema>;

/** 每日抽词请求：bankId 必填；order 取 random（随机）或 sequential（词库编排顺序）。 */
export const DailyPickOrderSchema = z.enum(['random', 'sequential']);
export type DailyPickOrder = z.infer<typeof DailyPickOrderSchema>;
export const DailyPickRequestSchema = z.object({
  lang: z.enum(['ja', 'en', 'ko']),
  count: z.number().int().min(1).max(50),
  order: DailyPickOrderSchema,
  bankId: z.string().min(1),
  courseUnitId: z.string().min(1).optional(),
}).strict();
export type DailyPickRequest = z.infer<typeof DailyPickRequestSchema>;

/** 每日抽词响应：locked 出现即整库被门拦下（words 为空），前端展示锁定横幅，不绕过。 */
export const DailyPickWordSchema = z.object({
  entryId: z.string(),
  headword: z.string(),
  reading: z.string().optional(),
  meanings: z.array(z.string()),
  partOfSpeech: z.string().optional(),
  sourceLabel: z.string(),
  collected: z.boolean(),
  studied: z.boolean(),
  jlpt: JlptLevelSchema.optional(),
});
export const DailyPickResponseSchema = z.object({
  words: z.array(DailyPickWordSchema),
  pick: z.object({
    bankId: z.string(),
    requested: z.number().int(),
    returned: z.number().int(),
    // 非日语不估计或继承 JLPT 等级。
    unlockedJlptMax: JlptLevelSchema.nullable(),
    skippedLocked: z.number().int(),
  }),
});
export type DailyPickResponse = z.infer<typeof DailyPickResponseSchema>;

/** 锁库响应（HTTP 409）：words 为空，data 携带解锁进度供横幅展示。 */
export const DailyPickLockedResponseSchema = DailyPickResponseSchema.extend({
  words: z.array(DailyPickWordSchema).max(0),
  locked: z.object({
    requiredJlpt: JlptLevelSchema,
    requiredMastery: z.number(),
    currentMastery: z.number(),
  }),
  error: z.object({ code: z.literal('E_BANK_LOCKED'), userMessage: z.string() }),
  data: z.object({ requiredMastery: z.number(), currentMastery: z.number() }),
});
export type DailyPickLockedResponse = z.infer<typeof DailyPickLockedResponseSchema>;

const localEntry = VocabularyEntrySchema.extend({
  id: z.string().min(1),
  cardId: z.string().min(1).optional(),
  // Ignore malformed saved explanations just as the Gateway does.
  learning: VocabularyEntrySchema.shape.learning.catch(undefined),
});

export function desktopVocabularySchema(
  userId: string,
  language: VocabularyEntry['language'],
  scope: VocabularyScope,
  vocabularyId?: string
) {
  return z
    .object({
      userId: z.literal(userId),
      language: z.literal(language),
      scope: VocabularyScopeSchema,
      vocabularyId: z.literal(vocabularyId),
      entries: z.array(localEntry),
    })
    .refine(({ scope: returned, entries }) => {
      if (returned.documentId !== scope.documentId || returned.chapterId !== scope.chapterId) return false;
      if (vocabularyId !== undefined && (entries.length > 1 || entries.some(row => row.id !== vocabularyId))) return false;
      const ids = new Set<string>();
      const cards = new Set<string>();
      const sources = new Set<string>();
      for (const entry of entries) {
        if (
          entry.language !== language ||
          ids.has(entry.id) ||
          entry.collected !== !!entry.cardId ||
          (entry.cardId && cards.has(entry.cardId)) ||
          (scope.documentId && !entry.sources.length)
        ) {
          return false;
        }
        ids.add(entry.id);
        if (entry.cardId) cards.add(entry.cardId);
        for (const source of entry.sources) {
          if (
            !source.documentId ||
            !source.chapterId ||
            !source.textbookVocabularyId ||
            sources.has(source.textbookVocabularyId) ||
            (scope.documentId && source.documentId !== scope.documentId) ||
            (scope.chapterId && source.chapterId !== scope.chapterId)
          )
            return false;
          sources.add(source.textbookVocabularyId);
        }
      }
      return true;
    })
    .transform((report) => report.entries);
}

export function desktopVocabularyReceipt(
  userId: string,
  vocabularyId: string,
  scope: VocabularyScope,
  language?: VocabularyEntry['language']
) {
  return VocabularyCollectionSchema.extend({ scope: VocabularyScopeSchema })
    .refine(
      ({ card, created, scope: returned }) =>
        returned.documentId === scope.documentId &&
        returned.chapterId === scope.chapterId &&
        card.userId === userId &&
        !!card.language &&
        (!language || card.language === language) &&
        card.vocabularyId === vocabularyId &&
        card.type === 'VOCABULARY' &&
        !!card.id.trim() &&
        Number.isFinite(Date.parse(card.fsrs.dueAt)) &&
        (!created || (card.fsrs.state === 'NEW' && card.fsrs.reps === 0))
    )
    .transform(({ card, created }) => ({ card, created }));
}

export const DesktopDailyPickReportSchema = DailyPickResponseSchema.extend({
  userId: z.string().min(1),
  request: DailyPickRequestSchema,
  locked: DailyPickLockedResponseSchema.shape.locked.nullable(),
});
