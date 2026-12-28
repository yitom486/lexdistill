import { z } from 'zod';
import {
  desktopVocabularyReceipt,
  desktopVocabularySchema,
  VocabularyScopeSchema,
  type VocabularyEntry,
  type VocabularyCollection,
  type VocabularyScope,
  type DailyPickRequest,
  EncounteredTermSchema,
  TargetLanguageSchema,
  type TargetLanguageCode as Language,
} from '@lexdistill/protocol';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import { desktopDailyPickSchema } from '@lexdistill/learner-core';
import type { DailyPickResult } from '../modules/dictionary/application/daily-pick.js';
import type { DictionaryTools, LexiconRepository } from '../modules/dictionary/ports.js';
import type { DictionaryPackage } from '../modules/dictionary/application/dictionary-packages.js';
import type {
  ExampleCache,
  ExampleTerm,
  TermExample,
} from '../modules/dictionary/application/term-examples.js';
import {
  createDesktopVocabulary,
  type NativeVocabulary,
  type VocabularyQuery,
} from './desktop-vocabulary.js';
import { desktopOwner } from './desktop-owner.js';

export type NativeDictionary = NativeVocabulary &
  DictionaryTools &
  ExampleCache &
  Pick<
    LexiconRepository,
    | 'searchLocalDictionary'
    | 'sampleLocalDictionaryEntries'
    | 'updateDictionarySourceConfig'
    | 'getDictionarySearchHistory'
    | 'listEncounteredTerms'
    | 'backfillEncounteredTermsFromHistory'
    | 'listWordlists'
  > & {
    vocabulary(language: string, scope: VocabularyScope): Promise<Result<VocabularyEntry[], BusinessError>>;
    collectVocabulary(
      vocabularyId: string,
      scope: VocabularyScope
    ): Promise<Result<VocabularyCollection, BusinessError>>;
    dailyPick(input: DailyPickRequest): Promise<Result<DailyPickResult, BusinessError>>;
    dictionaryPackages(): Promise<Result<DictionaryPackage[], BusinessError>>;
  };

type Query =
  | VocabularyQuery
  | { action: 'vocabulary'; language: Language; scope: VocabularyScope }
  | { action: 'collectVocabulary'; vocabularyId: string; scope: VocabularyScope }
  | { action: 'dailyPick'; request: DailyPickRequest }
  | { action: 'packages' }
  | { action: 'configure'; id: string; enabled?: boolean; priority?: number }
  | { action: 'search'; language: Language; query: string; limit: number }
  | { action: 'sample' | 'history' | 'terms'; language: Language; limit: number }
  | {
      action: 'lookup';
      request: { language: Language; query: string; actionId: string; documentId?: string | undefined };
      quote?: string | undefined;
    }
  | { action: 'hot'; language: Language; minExposures: number; limit: number }
  | { action: 'backfill' | 'wordlists'; language: Language }
  | { action: 'examples'; term: ExampleTerm }
  | { action: 'saveExamples'; term: ExampleTerm; examples: TermExample[] };
export type DictionaryRequest = { operation: 'studyDictionary'; userId: typeof desktopOwner; query: Query };

const text = z.string().min(1);
const count = z.number().int().nonnegative();
const time = text.refine((value) => Number.isFinite(Date.parse(value)));
const priority = count.max(999);
const distinct = (items: { id: string }[]) => new Set(items.map((i) => i.id)).size === items.length;
const pkg = z.object({
  id: text,
  language: TargetLanguageSchema,
  provider: text,
  version: text,
  sourceUrl: z.string(),
  licenseName: text,
  licenseUrl: z.string(),
  attribution: z.string(),
  description: z.string(),
  installerReady: z.boolean(),
  installMode: z.literal('on_demand'),
});
const packages = z
  .object({
    packages: z
      .discriminatedUnion('installed', [
        pkg
          .extend({
            installed: z.literal(true),
            installedAt: time,
            entryCount: count,
            enabled: z.boolean(),
            priority,
          })
          .strict(),
        pkg.extend({ installed: z.literal(false) }).strict(),
      ])
      .array()
      .min(1)
      .refine(distinct),
  })
  .strict()
  .transform((r) => r.packages);

const word = {
  headword: text,
  reading: text.optional(),
  meanings: z.string().array(),
  partOfSpeech: text.optional(),
  sourceLabel: z.string(),
};
const entries = (language: Language, limit: number) =>
  z
    .object({
      ...word,
      id: text,
      language: z.literal(language),
      licenseNote: z.string(),
      romanization: text.optional(),
      pronunciation: z.record(z.string(), z.unknown()).optional(),
      inflectionNote: text.optional(),
      frequency: z.number().finite().optional(),
      frequencies: z.object({ source: text, value: z.number().finite() }).strict().array().max(4).optional(),
    })
    .strict()
    .array()
    .max(limit)
    .refine(distinct);
const group = z
  .object({
    id: text,
    title: text,
    subtitle: z.string(),
    words: z
      .object({
        ...word,
        entryId: text,
        collected: z.boolean(),
        studied: z.boolean(),
        jlpt: text.optional(),
        cardId: text.optional(),
      })
      .strict()
      .refine((row) => row.collected === !!row.cardId)
      .transform(({ cardId: _, ...rest }) => rest)
      .array(),
  })
  .strict();
const history = z
  .object({ query: text, hitCount: count, topEntryId: text.optional(), createdAt: time })
  .strict();
const term = EncounteredTermSchema.extend({
  userId: z.literal(desktopOwner),
  headword: text,
  termKey: text,
  firstSeenAt: time,
  lastSeenAt: time,
})
  .strict()
  .refine((t) => t.exposureCount > 0 && t.lookupCount + t.readCount <= t.exposureCount);
const hotTerm = z
  .object({ headword: text, reading: text.optional(), exposureCount: count, lastSeenAt: time })
  .strict();
const scope = (language: Language) => ({ userId: z.literal(desktopOwner), language: z.literal(language) });
const bounded = (n: number, max: number) => Math.max(1, Math.min(max, Math.trunc(n)));
const invalid = () =>
  err(new BusinessError('E_INVALID_INPUT', '请核对词典参数、账号和语种。', 'VALIDATION', false));
function failure(raw: unknown, action: Query['action']) {
  const error = z.object({ error: text }).strict().safeParse(raw);
  if (error.success) {
    switch (error.data.error) {
      case 'missing':
        return err(
          new BusinessError('E_NOT_FOUND', '找不到指定的词典包、词汇或教材章节。', 'LEARNER_STATE', false)
        );
      case 'invalid':
        return invalid();
      case 'stale':
        return err(
          new BusinessError('E_INVALID_INPUT', '词典数据或查词请求已变化，请刷新核对。', 'VALIDATION', false)
        );
      case 'not_sent':
        return err(
          new BusinessError(
            'E_DICTIONARY_NOT_SENT',
            '词典请求未发出，请检查桌面连接后重试。',
            'DATABASE',
            false
          )
        );
    }
  }
  return [
    'saveLearning',
    'reading',
    'configure',
    'lookup',
    'backfill',
    'saveExamples',
    'collectVocabulary',
  ].includes(action)
    ? err(
        new BusinessError(
          'E_DICTIONARY_UNCONFIRMED',
          '无法确认词典写入结果，请刷新后核对。',
          'DATABASE',
          false
        )
      )
    : err(new BusinessError('E_DICTIONARY_READ', '无法核对本机词典数据，请刷新重试。', 'DATABASE'));
}

export function createDesktopDictionary(
  send: (input: DictionaryRequest) => Promise<unknown>
): NativeDictionary {
  async function request<T>(
    query: Query,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>
  ): Promise<Result<T, BusinessError>> {
    const operation = 'studyDictionary';
    const raw = await send({ operation, userId: desktopOwner, query });
    const envelope = z
      .object({
        operation: z.literal(operation),
        userId: z.literal(desktopOwner),
        action: z.literal(query.action),
        data: z.unknown(),
      })
      .strict()
      .safeParse(raw);
    if (!envelope.success) return failure(raw, query.action);
    const reply = schema.safeParse(envelope.data.data);
    return reply.success ? ok(reply.data) : failure(raw, query.action);
  }
  return {
    ...createDesktopVocabulary(request),
    async vocabulary(lang, scope) {
      const language = TargetLanguageSchema.safeParse(lang);
      const parsed = VocabularyScopeSchema.safeParse(scope);
      if (!language.success || !parsed.success) return invalid();
      return request(
        { action: 'vocabulary', language: language.data, scope: parsed.data },
        desktopVocabularySchema(desktopOwner, language.data, parsed.data)
      );
    },
    async collectVocabulary(vocabularyId, scope) {
      const parsed = VocabularyScopeSchema.safeParse(scope);
      if (!vocabularyId.trim() || !parsed.success) return invalid();
      return request(
        { action: 'collectVocabulary', vocabularyId, scope: parsed.data },
        desktopVocabularyReceipt(desktopOwner, vocabularyId, parsed.data)
      );
    },
    async dailyPick(input) {
      const result = await request(
        { action: 'dailyPick', request: input },
        z.union([
          desktopDailyPickSchema(desktopOwner, input),
          z.object({ blocked: z.enum(['bank', 'unit']) }).strict(),
        ])
      );
      if (!result.ok) return result;
      const data = result.value;
      if (!('blocked' in data)) return ok(data);
      return data.blocked === 'bank'
        ? err(
            new BusinessError('E_BANK_LOCKED', '单元词汇所属词库尚未解锁，请先完成基础学习。', 'VALIDATION')
          )
        : err(new BusinessError('E_INVALID_INPUT', '请选择当前语种的词汇单元', 'VALIDATION'));
    },
    dictionaryPackages: () => request({ action: 'packages' }, packages),
    async updateDictionarySourceConfig(id, patch) {
      if (
        !id.trim() ||
        (patch.enabled === undefined && patch.priority === undefined) ||
        (patch.priority !== undefined && !priority.safeParse(patch.priority).success)
      )
        return invalid();
      return request(
        { action: 'configure', id, ...patch },
        z
          .object({ id: z.literal(id), enabled: z.boolean(), priority })
          .strict()
          .refine(
            (row) =>
              (patch.enabled === undefined || row.enabled === patch.enabled) &&
              (patch.priority === undefined || row.priority === patch.priority)
          )
      );
    },
    searchLocalDictionary(language, query, n = 20) {
      const limit = bounded(n, 50);
      return request({ action: 'search', language, query, limit }, entries(language, limit));
    },
    sampleLocalDictionaryEntries(language, n = 10) {
      const limit = bounded(n, 50);
      return request({ action: 'sample', language, limit }, entries(language, limit));
    },
    lookup({ language, query, documentId, quote }, actionId) {
      return request(
        { action: 'lookup', request: { language, query, documentId, actionId }, quote },
        z
          .object({
            ...scope(language),
            query: z.literal(query),
            documentId: z.literal(documentId ?? null),
            actionId: z.literal(actionId),
            kind: z.enum(['none', 'direct', 'inflection', 'fullText']),
            entries: entries(language, 20),
            externalLookup: z
              .object({ provider: z.literal('OJAD'), url: text, opensExternally: z.literal(true) })
              .strict()
              .optional(),
          })
          .strict()
          .refine(
            (r) =>
              (r.kind === 'none') === (r.entries.length === 0) &&
              !!r.externalLookup === (language === 'ja' && r.entries.length === 0)
          )
          .transform((r) => r.entries)
      );
    },
    async getDictionarySearchHistory(id, language, n = 10) {
      if (id !== desktopOwner) return invalid();
      const limit = bounded(n, 20);
      return request(
        { action: 'history', language, limit },
        z
          .object({ ...scope(language), items: history.array().max(limit) })
          .strict()
          .refine((r) => new Set(r.items.map((i) => i.query)).size === r.items.length)
          .transform((r) => r.items)
      );
    },
    async listEncounteredTerms(id, lang, n = 50) {
      const parsed = TargetLanguageSchema.safeParse(lang);
      if (id !== desktopOwner || !parsed.success) return invalid();
      const language = parsed.data;
      const limit = bounded(n, 100);
      return request(
        { action: 'terms', language, limit },
        z
          .object({ ...scope(language), terms: term.array().max(limit) })
          .strict()
          .refine(
            (r) =>
              r.terms.every((t) => t.language === language) &&
              new Set(r.terms.map((t) => t.termKey)).size === r.terms.length
          )
          .transform((r) => r.terms)
      );
    },
    hot(language, minExposures, limit) {
      return request(
        { action: 'hot', language, minExposures, limit },
        z
          .object({
            language: z.literal(language),
            seen: count.max(100),
            collected: count,
            uncollectedHot: count,
            hot: hotTerm.array(),
          })
          .strict()
          .refine(
            (r) =>
              r.collected + r.uncollectedHot <= r.seen &&
              r.hot.length === Math.min(limit, r.uncollectedHot) &&
              r.hot.every(
                (t, i) =>
                  t.exposureCount >= minExposures &&
                  (i === 0 || t.exposureCount <= r.hot[i - 1]!.exposureCount)
              )
          )
          .transform(({ language: _, ...result }) => result)
      );
    },
    async backfillEncounteredTermsFromHistory(id, lang) {
      const parsed = TargetLanguageSchema.safeParse(lang);
      if (id !== desktopOwner || !parsed.success) return invalid();
      const language = parsed.data;
      return request(
        { action: 'backfill', language },
        z
          .object({ ...scope(language), terms: count, occurrences: count })
          .strict()
          .refine((r) => r.terms === r.occurrences)
          .transform(({ terms, occurrences }) => ({ terms, occurrences }))
      );
    },
    async listWordlists(id, lang) {
      const parsed = TargetLanguageSchema.safeParse(lang);
      if (id !== desktopOwner || !parsed.success) return invalid();
      const language = parsed.data;
      return request(
        { action: 'wordlists', language },
        z
          .object({ ...scope(language), groups: group.array().refine(distinct) })
          .strict()
          .transform((r) => r.groups)
      );
    },
    examples(term, generated) {
      const query: Query = generated
        ? { action: 'saveExamples', term, examples: generated }
        : { action: 'examples', term };
      return request(
        query,
        z
          .object({
            language: z.literal(term.language),
            headword: z.literal(term.headword),
            reading: z.literal(term.reading),
            examples: z
              .object({ sentence: text, translation: text, cached: z.boolean() })
              .strict()
              .array()
              .min(generated ? 1 : 0)
              .max(2),
          })
          .strict()
          .refine(
            (r) =>
              r.examples.every((e) => e.cached) ||
              (!!generated &&
                r.examples.length === generated.length &&
                r.examples.every(
                  (e, i) =>
                    !e.cached &&
                    e.sentence === generated[i]?.sentence &&
                    e.translation === generated[i]?.translation
                ))
          )
          .transform((r) => r.examples)
      );
    },
  };
}
