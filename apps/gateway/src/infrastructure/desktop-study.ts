import { z } from 'zod';
import { DocumentSourceKindSchema, TargetLanguageSchema } from '@lexdistill/protocol';
import { type BusinessError, ok, type Result } from '@lexdistill/shared';
import type { StudySourceFilter, StudySourceRepository } from '../modules/library/ports.js';

type Mode = 'search' | 'exact' | 'windows' | 'explore' | 'discover';
export interface StudySearchRequest {
  operation: 'studySearch';
  userId: string;
  filter: StudySourceFilter;
  mode: Mode;
  query: string;
}
type Read = <T>(request: StudySearchRequest, schema: z.ZodType<T, z.ZodTypeDef, unknown>) =>
  Promise<Result<T, BusinessError>>;

const id = z.string().min(1);
const bounded = (max: number) => z.string().refine(value => Array.from(value).length <= max);
const unique = (rows: { ref: string }[]) => new Set(rows.map(r => r.ref)).size === rows.length;
// Mirror SQLite's built-in lower(), which folds ASCII only.
const fold = (value: string) => value.replace(/[A-Z]/g, c => c.toLowerCase());
const contains = (text: string, query: string) => fold(text).includes(fold(query));

function receipt({ mode, query, filter }: StudySearchRequest) {
  return z.object({
    mode: z.literal(mode), query: z.literal(query),
    filter: z.object({
      documentId: z.literal(filter.documentId), language: z.literal(filter.language),
      sourceKind: z.literal(filter.sourceKind), limit: z.literal(filter.limit), offset: z.literal(filter.offset),
    }).strict(),
  }).strict();
}

function source(filter: StudySourceFilter, size: number) {
  return z.object({
    documentId: filter.documentId ? z.literal(filter.documentId) : id,
    title: z.string(), language: filter.language ? z.literal(filter.language) : TargetLanguageSchema,
    sourceKind: filter.sourceKind ? z.literal(filter.sourceKind) : DocumentSourceKindSchema,
    chapterId: id.nullable(), kind: z.enum(['document', 'article', 'sentence', 'knowledge']),
    ref: id, excerpt: bounded(size),
  }).strict();
}

type Source = z.infer<ReturnType<typeof source>>;
function validSources(rows: Source[], query: string, exact: boolean) {
  return new Set(rows.map(row => JSON.stringify([row.kind, row.ref]))).size === rows.length
    && rows.every(row => (row.kind === 'document'
      ? row.chapterId === null && row.documentId === row.ref : row.chapterId !== null)
      && (exact ? row.excerpt.includes(query) : contains(row.excerpt, query)));
}

export function createStudySearch(read: Read): Pick<StudySourceRepository, 'studySources' | 'studyWindows' | 'studyPoints'> {
  return {
    async studySources(userId, filter, query, exact = false) {
      const request: StudySearchRequest = { operation: 'studySearch', userId, filter, query,
        mode: exact ? 'exact' : query ? 'search' : 'explore' };
      const result = await read(request, receipt(request).extend({
        rows: source(filter, 540).array().max(filter.limit).refine(rows => validSources(rows, query, exact)),
      }));
      return result.ok ? ok(result.value.rows) : result;
    },
    async studyWindows(userId, filter, query) {
      const request: StudySearchRequest = { operation: 'studySearch', userId, filter, query, mode: 'windows' };
      const item = source(filter, 1080).extend({ clippedStart: z.boolean(), clippedEnd: z.boolean() });
      const result = await read(request, receipt(request).extend({
        rows: item.array().max(filter.limit).refine(rows => validSources(rows, query, false)),
      }));
      return result.ok ? ok(result.value.rows) : result;
    },
    async studyPoints(userId, filter, query = '') {
      const request: StudySearchRequest = { operation: 'studySearch', userId, filter, query, mode: 'discover' };
      const example = z.object({ ref: id, quote: bounded(360).refine(q => Array.from(q).length >= 3) }).strict();
      const point = z.object({
        documentId: filter.documentId ? z.literal(filter.documentId) : id,
        documentTitle: z.string(), chapterId: id, ref: id, title: bounded(120), explanation: bounded(420),
        examples: example.array().max(3).refine(unique),
      }).strict().refine(row => {
        const needle = row.title.trim() || query;
        return row.examples.every(item => needle && contains(item.quote, needle));
      });
      const result = await read(request, receipt(request).extend({ rows: point.array().max(filter.limit).refine(unique) }));
      return result.ok ? ok(result.value.rows) : result;
    },
  };
}
