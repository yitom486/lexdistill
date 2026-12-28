import { z } from 'zod';
import {
  ChapterManifestSchema, PendingChapterSchema, projectTextbook, matchesChapter,
  projectSavedChapter, SavedChapterSnapshotSchema, StoredChapterSnapshotSchema,
} from '@lexdistill/document-model';
import { AnnotationItemSchema, GeneratedQuestionSchema, TextbookInspectionDocSummarySchema, VerifiedTextbookInspectionSchema } from '@lexdistill/protocol';
import { BusinessError, err, generateId, ok } from '@lexdistill/shared';
import { createCoachReader, type CoachRequest } from './desktop-coach.js';
import { createStudySearch, type StudySearchRequest } from './desktop-study.js';
import type { NativeTextbooks } from './repositories/library.js';

type Scope = Parameters<NativeTextbooks['readTextbookChapter']>[0];
type StudyRequest = {
  [K in 'studyCatalog' | 'studySlice' | 'studyAnnotations']:
    { operation: K; userId: string } & Parameters<NativeTextbooks[K]>[1]
}['studyCatalog' | 'studySlice' | 'studyAnnotations'];
export type TextbookRequest =
  | StudyRequest
  | StudySearchRequest
  | CoachRequest
  | (Scope & { operation: 'quizQuestions'; count: number })
  | (Scope & { operation: 'readChapter' | 'previewChapter' })
  | { operation: 'findPdf' | 'inspectPdf'; userId: string; fingerprint: string }
  | (Omit<Scope, 'chapterId'> & { operation: 'readingPosition' | 'assetStats' | 'lessonSlots' | 'pendingChapters' | 'requireDocument' });

const text = z.string().min(1);
const matches = (expected: string | undefined) => expected === undefined ? z.string() : z.literal(expected);
const unique = (rows: { id: string }[]) => new Set(rows.map(row => row.id)).size === rows.length;
const question = GeneratedQuestionSchema.pick({
  prompt: true, content: true, options: true, correctAnswer: true, explanation: true,
  acceptableVariants: true, testedSkillId: true,
}).extend({
  type: z.enum(['MULTIPLE_CHOICE', 'FILL_IN_BLANK', 'TRANSLATION']),
  difficultyTier: z.literal(2), prompt: text, content: text, correctAnswer: text,
  options: text.array().min(2).max(26).optional(),
}).strict().refine(q => q.type === 'MULTIPLE_CHOICE'
  ? q.options?.includes(q.correctAnswer) : q.options === undefined);

const count = z.number().int().nonnegative().safe();
const stats = z.object({
  documentId: z.string(), lessons: count, readyLessons: count, passageLessons: count,
  lines: count, vocab: count, grammar: count, exercises: count,
  lessonDetails: TextbookInspectionDocSummarySchema.shape.lessonDetails,
}).strict().refine(report => {
  const rows = report.lessonDetails;
  const sum = (key: 'lineCount' | 'vocabCount' | 'grammarCount' | 'exerciseCount') =>
    rows.reduce((n, row) => n + row[key], 0);
  return report.lessons === rows.length && new Set(rows.map(row => row.lessonId)).size === rows.length
    && rows.every(row => row.lessonId && row.title && row.hasPassage === (row.lineCount > 0))
    && report.readyLessons === rows.filter(row => row.status === 'ready').length
    && report.passageLessons === rows.filter(row => row.hasPassage).length
    && report.lines === sum('lineCount') && report.vocab === sum('vocabCount')
    && report.grammar === sum('grammarCount') && report.exercises === sum('exerciseCount');
});
const manifest = ChapterManifestSchema.element;
const slot = manifest.omit({ id: true, order: true }).extend({
  documentId: z.string(), lessonId: manifest.shape.id, lessonNumber: manifest.shape.order,
  sortOrder: manifest.shape.order, kind: manifest.shape.kind.removeDefault(), parentId: z.null(),
  hasPassage: z.boolean(), hasPreview: z.boolean(), hasSummary: z.boolean(),
});
const pending = z.object({ documentId: z.string(), requests: PendingChapterSchema.array() }).strict();
const slots = z.object({ documentId: z.string(), slots: slot.array() }).strict();

const unavailable = () => err(new BusinessError('E_TEXTBOOK_READ',
  '无法核对本机教材内容，请检查原任务及已保存章节后重试。', 'DATABASE'));

export function createNativeTextbooks(send: (request: TextbookRequest) => Promise<unknown>): NativeTextbooks {
  async function read<T>(request: TextbookRequest, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
    const reply = await send(request);
    if (z.object({ error: z.literal('tooLarge') }).strict().safeParse(reply).success) {
      return err(new BusinessError('E_TEXTBOOK_READ', '教材读取结果超过桌面通道大小限制，已停止读取。', 'DATABASE'));
    }
    if (request.operation === 'quizQuestions'
      && z.object({ error: z.literal('stale') }).strict().safeParse(reply).success) {
      return err(new BusinessError('E_CHAPTER_STALE',
        '本课尚未就绪或原书答案已变更，请先核对章节状态和答案再出题。', 'TOOL_EXECUTION'));
    }
    if (['pendingChapters', 'previewChapter', 'requireDocument', 'studySlice', 'studyAnnotations', 'quizQuestions'].includes(request.operation)
      && z.object({ error: z.literal('missing') }).strict().safeParse(reply).success) {
      return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的教材。', 'LEARNER_STATE'));
    }
    const envelope = z.object({ userId: z.literal(request.userId), data: z.unknown() }).strict().safeParse(reply);
    if (!envelope.success) return unavailable();
    const parsed = schema.safeParse(envelope.data.data);
    return parsed.success ? ok(parsed.data) : unavailable();
  }

  return {
    ...createStudySearch(read),
    coach: createCoachReader(read),
    async getReadingPosition(userId, documentId) {
      if (!documentId) return err(new BusinessError('E_INVALID_INPUT', 'documentId 非法', 'VALIDATION'));
      const doc = z.literal(documentId);
      const result = await read({ operation: 'readingPosition', userId, documentId }, z.union([
        z.object({ documentId: doc, locator: z.null() }).strict(),
        z.object({ documentId: doc, locator: z.record(z.unknown()), revision: text }).strict(),
      ]));
      if (!result.ok) return result;
      const row = result.value;
      return ok(row.locator === null ? null : { userId, documentId, locator: row.locator, updatedAt: row.revision });
    },
    async studyCatalog(userId, filter) {
      const item = z.object({
        id: matches(filter.documentId), title: z.string(), language: matches(filter.language),
        sourceKind: matches(filter.sourceKind), updatedAt: text,
      }).strict();
      const result = await read({ operation: 'studyCatalog', userId, ...filter }, z.object({
        offset: z.literal(filter.offset), limit: z.literal(filter.limit),
        documents: item.array().max(filter.limit).refine(unique),
      }).strict());
      return result.ok ? ok(result.value.documents) : result;
    },
    async studySlice(userId, input) {
      const result = await read({ operation: 'studySlice', userId, ...input }, z.object({
        documentId: z.literal(input.documentId), language: matches(input.language),
        start: z.literal(input.start), end: z.literal(input.end),
        units: z.number().int().min(0).max(65535).array().max(input.end - input.start),
      }).strict());
      return result.ok ? ok(String.fromCharCode(...result.value.units)) : result;
    },
    async studyAnnotations(userId, input) {
      const documentId = z.literal(input.documentId);
      const note = AnnotationItemSchema.extend({
        id: text, documentId, userId: z.literal(userId), createdBy: AnnotationItemSchema.shape.createdBy.removeDefault(),
        startOffset: z.number().int(), endOffset: z.number().int(),
      }).strict();
      const result = await read({ operation: 'studyAnnotations', userId, ...input }, z.object({
        documentId, language: matches(input.language), offset: z.literal(input.offset), limit: z.literal(input.limit),
        annotations: note.array().max(input.limit).refine(unique),
      }).strict());
      return result.ok ? ok(result.value.annotations) : result;
    },
    async quizQuestions({ userId, documentId, chapterId }, count) {
      const result = await read({ operation: 'quizQuestions', userId, documentId, chapterId, count }, z.object({
        documentId: z.literal(documentId), chapterId: z.literal(chapterId), language: z.enum(['en', 'ja', 'ko']),
        bookTitle: text, lessonTitle: text, questions: question.array().max(count),
      }).strict());
      if (!result.ok) return result;
      const { bookTitle, lessonTitle, language, questions } = result.value;
      const prefix = language === 'ja' ? 'jp' : language;
      if (questions.some(q => q.testedSkillId !== `${prefix}.vocab.review`
        && q.testedSkillId !== `${prefix}.sentence.review`)) return unavailable();
      if (!questions.length) return err(new BusinessError('E_CONTENT_EMPTY',
        '本课暂无可用语料出题，请先抽取生词或确认课文已导入。', 'TOOL_EXECUTION'));
      return ok({ bookTitle, lessonTitle, questions: questions.map(q => ({ ...q, id: generateId('q_txbook') })) });
    },
    async requireOwnedDocument(userId, documentId) {
      const result = await read({ operation: 'requireDocument', userId, documentId },
        z.object({ documentId: z.literal(documentId) }).strict());
      return result.ok ? ok(undefined) : result;
    },
    async readSavedTextbookChapter({ userId, documentId, chapterId }) {
      const result = await read({ operation: 'previewChapter', userId, documentId, chapterId }, SavedChapterSnapshotSchema);
      if (!result.ok) return result;
      try {
        return ok(projectSavedChapter(result.value, documentId, chapterId));
      } catch (cause) {
        return cause instanceof BusinessError ? err(cause) : unavailable();
      }
    },
    async findTextbookIdByFingerprint(userId, fingerprint) {
      const result = await read({ operation: 'findPdf', userId, fingerprint },
        z.object({ fingerprint: z.literal(fingerprint), documentId: z.string().trim().min(1).nullable() }).strict());
      return result.ok ? ok(result.value.documentId) : result;
    },
    async inspectTextbookFingerprint(userId, fingerprint) {
      const result = await read({ operation: 'inspectPdf', userId, fingerprint },
        z.object({ fingerprint: z.literal(fingerprint), report: VerifiedTextbookInspectionSchema }).strict());
      return result.ok ? ok(result.value.report) : result;
    },
    async pendingChapterRequests(userId, documentId) {
      const result = await read({ operation: 'pendingChapters', userId, documentId }, pending);
      if (!result.ok) return result;
      const { requests } = result.value;
      if (result.value.documentId !== documentId || new Set(requests.map(row => row.chapterId)).size !== requests.length
        || new Set(requests.map(row => row.attemptId)).size !== requests.length) {
        return unavailable();
      }
      return ok(requests);
    },
    async getTextbookAssetStats(documentId, userId) {
      const value = await read({ operation: 'assetStats', userId, documentId }, stats);
      if (!value.ok) return value;
      return value.value.documentId === documentId ? value : unavailable();
    },
    async listTextbookLessonSlots(documentId, userId) {
      const value = await read({ operation: 'lessonSlots', userId, documentId }, slots);
      if (!value.ok) return value;
      const rows = value.value.slots;
      if (value.value.documentId !== documentId || new Set(rows.map(row => row.lessonId)).size !== rows.length
        || rows.some(row => row.documentId !== documentId || row.sortOrder !== row.lessonNumber)) return unavailable();
      return ok(rows.map(({ tocEntries, ...row }) => ({ ...row, ...(tocEntries ? { tocEntries } : {}) })));
    },
    async readTextbookChapter({ userId, documentId, chapterId }) {
      const request = { userId, documentId, chapterId, operation: 'readChapter' } satisfies TextbookRequest;
      const value = await read(request, StoredChapterSnapshotSchema);
      if (!value.ok) return value;
      if (!matchesChapter(value.value, request)) return unavailable();
      try {
        // Use the same exercise, example and printed-answer checks as the saved textbook viewer.
        const content = projectTextbook(value.value.document).lessons[0]?.learningContent;
        return content ? ok(content) : unavailable();
      } catch (cause) {
        return cause instanceof BusinessError ? err(cause) : unavailable();
      }
    },
  };
}
