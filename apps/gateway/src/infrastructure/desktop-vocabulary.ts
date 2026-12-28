import { z } from 'zod';
import {
  desktopVocabularySchema,
  TargetLanguageSchema,
  JlptLevelSchema,
  type TargetLanguageCode as Language,
} from '@lexdistill/protocol';
import { VocabularyLearningContentSchema } from '@lexdistill/document-model';
import { BusinessError, err, type Result } from '@lexdistill/shared';
import type {
  RecordReadingExposuresInput,
  SaveVocabularyLearningInput,
  VocabularyMasteryRow,
} from '@lexdistill/storage-sqlite';
import type { VocabularyLearningRepo } from '../modules/vocabulary-learning/application/vocabulary-learning-service.js';
import type { LexiconRepository } from '../modules/dictionary/ports.js';
import { desktopOwner } from './desktop-owner.js';

type Save = Omit<SaveVocabularyLearningInput, 'userId'>;
export type VocabularyQuery =
  | { action: 'word'; language: Language; vocabularyId: string }
  | { action: 'resolveWord'; textbookVocabularyId: string }
  | { action: 'mastery'; language: Language }
  | { action: 'saveLearning'; input: Save }
  | {
      action: 'reading';
      language: Language;
      documentId: string;
      lessonId: string;
      terms: RecordReadingExposuresInput['terms'];
    };

export type NativeVocabulary = VocabularyLearningRepo &
  Pick<LexiconRepository, 'recordReadingExposures'> & {
    getVocabularyMasteryByJlpt(
      userId: string,
      language: string
    ): Promise<Result<VocabularyMasteryRow[], BusinessError>>;
  };

type Dispatch = <T>(
  query: VocabularyQuery,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
) => Promise<Result<T, BusinessError>>;
const text = z.string().trim().min(1);
const count = z.number().int().nonnegative().safe();
const mastery = z
  .object({ jlpt: JlptLevelSchema, total: count.min(1), stable: count })
  .strict()
  .refine((row) => row.stable <= row.total);
const invalid = () =>
  err(new BusinessError('E_INVALID_INPUT', '请核对当前词汇、语种与教材章节。', 'VALIDATION', false));

function saved({ target, taskId, language }: Save) {
  const identity = { kind: z.literal(target.kind), vocabularyId: z.literal(target.vocabularyId) };
  const expected =
    target.kind === 'global'
      ? z.object(identity).strict()
      : z
          .object({
            ...identity,
            textbookVocabularyId: z.literal(target.textbookVocabularyId),
            documentId: z.literal(target.documentId),
            chapterId: z.literal(target.chapterId),
          })
          .strict();
  return z
    .object({
      taskId: z.literal(taskId),
      language: z.literal(language),
      target: expected,
      version: count.min(1),
      updatedAt: z.string().datetime(),
    })
    .strict()
    .transform(({ version, updatedAt }) => ({ version, updatedAt }));
}

export function createDesktopVocabulary(request: Dispatch): NativeVocabulary {
  return {
    async resolveTextbookWord(owner, textbookVocabularyId) {
      if (owner !== desktopOwner || !textbookVocabularyId.trim()) return invalid();
      return request(
        { action: 'resolveWord', textbookVocabularyId },
        z
          .object({
            textbookVocabularyId: z.literal(textbookVocabularyId),
            word: z.object({ vocabularyId: text, language: TargetLanguageSchema }).strict().nullable(),
          })
          .strict()
          .transform((row) => row.word ?? undefined)
      );
    },
    async getVocabularyById(owner, lang, vocabularyId) {
      const language = TargetLanguageSchema.safeParse(lang);
      if (owner !== desktopOwner || !language.success || !vocabularyId.trim()) return invalid();
      return request(
        { action: 'word', language: language.data, vocabularyId },
        desktopVocabularySchema(owner, language.data, {}, vocabularyId).transform((rows) => rows[0])
      );
    },
    async getVocabularyMasteryByJlpt(owner, lang) {
      const language = TargetLanguageSchema.safeParse(lang);
      if (owner !== desktopOwner || !language.success) return invalid();
      return request(
        { action: 'mastery', language: language.data },
        z
          .object({
            language: z.literal(language.data),
            rows: mastery.array().max(5),
          })
          .strict()
          .refine((result) => new Set(result.rows.map((row) => row.jlpt)).size === result.rows.length)
          .transform((result) => result.rows)
      );
    },
    async saveVocabularyLearning(owner, input) {
      const content = VocabularyLearningContentSchema.safeParse(input.content);
      if (owner !== desktopOwner || !content.success || !input.sessionId.trim() || !input.taskId.trim())
        return invalid();
      return request({ action: 'saveLearning', input: { ...input, content: content.data } }, saved(input));
    },
    async recordReadingExposures({ userId, language: lang, documentId, lessonId, terms }) {
      const language = TargetLanguageSchema.safeParse(lang);
      if (
        userId !== desktopOwner ||
        !language.success ||
        !documentId.trim() ||
        !lessonId.trim() ||
        !terms.length ||
        terms.length > 50
      )
        return invalid();
      return request(
        { action: 'reading', language: language.data, documentId, lessonId, terms },
        z
          .object({
            language: z.literal(language.data),
            documentId: z.literal(documentId),
            lessonId: z.literal(lessonId),
            recorded: count,
            skipped: z.boolean(),
          })
          .strict()
          .refine((row) => row.recorded === (row.skipped ? 0 : terms.length))
          .transform(({ skipped, recorded }) => ({ skipped, recorded }))
      );
    },
  };
}
