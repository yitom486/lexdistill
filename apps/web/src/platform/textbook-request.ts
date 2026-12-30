import { z } from 'zod';
import {
  GeneratedQuestionSchema, AnnotationItemSchema, TextbookGrowthResponseSchema, ExerciseGradeSchema, TextbookExerciseAttemptSchema,
  SubmitTextbookExerciseSchema, ExerciseSnapshotSchema, type ExerciseSnapshot, type SubmitTextbookExercise, type AnnotationKind,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { inferLanguageFromSkillId } from '@lexdistill/shared';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { invokeLocal } from './local-review.js';

export interface TextImportRequest {
  text: string;
  filename: string;
  requestId: string;
}

const filePatterns = {
  text: /^[^/\\\x00-\x1f]+\.(txt|md|markdown)$/i,
  epub: /^[^/\\\x00-\x1f]+\.epub$/i,
  mobi: /^[^/\\\x00-\x1f]+\.(mobi|azw)$/i,
  pdftext: /^[^/\\\x00-\x1f]+\.pdf$/i,
};
export type FileKind = keyof typeof filePatterns;
type SourceKind = FileKind | 'url';

function readImportReceipt(raw: unknown, requestId: string, kind: SourceKind, filename?: string) {
  const taskPrefix = `import_${kind}_`;
  const filePattern = kind === 'url' ? /^网页-[a-z0-9.:\-]+$/i : filePatterns[kind];
  const result = z.object({
    userId: z.literal(DEFAULT_USER_ID),
    data: z.object({
      requestId: z.literal(requestId),
      filename: filename === undefined ? z.string().max(256).regex(filePattern) : z.literal(filename.trim()),
      documentId: z.string().regex(new RegExp(`^doc_${kind}_[a-f0-9]{64}$`)),
      taskId: z.string().startsWith(taskPrefix).refine(id => z.string().uuid().safeParse(id.slice(taskPrefix.length)).success),
      title: z.string().trim().min(1), lessons: z.number().int().min(1).max(64),
      language: z.enum(['en', 'ja', 'ko']),
    }).strict(),
  }).strict().safeParse(raw);
  if (!result.success) throw new Error('导入回执与当前档案或教材不符，请重试。');
  return result.data.data;
}

export async function localImportText(text: string, filename = '未命名.txt') {
  const requestId = crypto.randomUUID();
  const request: TextImportRequest = { text, filename, requestId };
  return readImportReceipt(await invokeLocal('local_import_text', { request }), requestId, 'text', filename);
}

const pickerCommands = {
  text: 'local_import_text_file',
  epub: 'local_import_epub_file',
  mobi: 'local_import_mobi_file',
  pdftext: 'local_import_pdftext_file',
} satisfies Record<FileKind, string>;

export async function localImportBookFile(kind: FileKind) {
  const requestId = crypto.randomUUID();
  const raw = await invokeLocal(pickerCommands[kind], { requestId });
  return raw === null ? null : readImportReceipt(raw, requestId, kind);
}

export async function localImportDocumentPath(filePath: string) {
  const requestId = crypto.randomUUID();
  const raw = await invokeLocal('local_import_document_path', { filePath, requestId });
  if (raw === null) return null;
  const filename = filePath.split(/[/\\]/).pop()?.trim() ?? '';
  const kind = (Object.keys(filePatterns) as FileKind[]).find(k => filePatterns[k].test(filename));
  if (!kind) throw new Error('导入回执与所选文件格式不符。');
  return readImportReceipt(raw, requestId, kind, filename);
}

export async function localImportWebArticle(url: string) {
  const requestId = crypto.randomUUID();
  const raw = await invokeLocal('local_import_web_article', { url, requestId });
  return readImportReceipt(raw, requestId, 'url');
}

export type AnnotationCursor = { id: string; createdAt: string };

export type TextbookRead =
  | { kind: 'shelf'; view: import('./textbook-shelf.js').ShelfView }
  | { kind: 'shelfTitles'; language: TrackLanguage }
  | { kind: 'shelfDirectory'; documentId: string }
  | { kind: 'readLesson'; documentId: string; nodeId: string }
  | { kind: 'lessonStats'; documentId: string }
  | { kind: 'growth'; documentId: string; chapterId: string }
  | { kind: 'chapter'; documentId: string; nodeId: string }
  | { kind: 'annotationPage'; documentId: string; before: AnnotationCursor | null }
  | { kind: 'slots' | 'importProgress' | 'annotationCount' | 'position' | 'pending'; documentId: string };

export async function textbookRequest(request: TextbookRead) {
  const receipt = z.object({ userId: z.literal(DEFAULT_USER_ID), data: z.unknown() }).strict()
    .safeParse(await invokeLocal('local_textbooks', { request }));
  if (!receipt.success) throw new Error('教材回执与当前档案不符，请重新读取。');
  const data = receipt.data.data;
  if (request.kind === 'slots') {
    const scoped = z.object({ documentId: z.literal(request.documentId) }).safeParse(data);
    if (!scoped.success) throw new Error('教材回执与当前文档不符，请重新读取。');
    return data;
  }
  if (request.kind !== 'position') return data;
  return parsePosition(data, request.documentId);
}

function parsePosition(data: unknown, documentId: string): (Record<string, unknown> & { revision: string }) | null {
  const position = z.union([
    z.object({ documentId: z.literal(documentId), locator: z.null() }).strict(),
    z.object({ documentId: z.literal(documentId), locator: z.record(z.unknown()), revision: z.string().min(1) }).strict(),
  ]).safeParse(data);
  if (!position.success) throw new Error('阅读位置读取失败，请重试。');
  const row = position.data;
  return row.locator === null ? null : { ...row.locator, revision: row.revision };
}

export type AnnotationInput = {
  documentId: string; kind: AnnotationKind; quote: string; note?: string;
  startOffset?: number; endOffset?: number; pageNumber?: number;
};

export interface ReadingPositionLocator {
  lessonId?: string;
  page?: number;
  viewMode?: string;
}

export type TextbookWrite =
  | ({ kind: 'lessonQuiz' } & LessonQuizInput)
  | { kind: 'submitExercise'; documentId: string; input: ObjectiveInput }
  | ({ kind: 'recordExposures' } & ReadingExposure)
  | { kind: 'annotate'; requestId: string; documentId: string; input: Omit<AnnotationInput, 'documentId'> }
  | { kind: 'savePosition'; documentId: string; locator: ReadingPositionLocator; expected: string | null };

async function write(request: TextbookWrite) {
  const result = z.object({ userId: z.literal(DEFAULT_USER_ID), data: z.unknown() }).strict()
    .safeParse(await invokeLocal('local_textbook_write', { request }));
  if (!result.success) throw new Error('保存回执与当前档案不符，请重新读取。');
  return result.data.data;
}

interface LessonQuizInput {
  documentId: string;
  lessonId: string;
  language: TrackLanguage;
  count: number;
  requestId: string;
}

export async function localLessonQuiz(input: LessonQuizInput) {
  const { documentId, lessonId, language, count, requestId } = input;
  const question = GeneratedQuestionSchema.extend({
    id: z.string().min(1), type: z.enum(['MULTIPLE_CHOICE', 'FILL_IN_BLANK', 'TRANSLATION']),
    content: z.string().min(1), correctAnswer: z.string().trim().min(1), difficultyTier: z.literal(2),
  });
  const result = z.object({
    documentId: z.literal(documentId), lessonId: z.literal(lessonId), requestId: z.literal(requestId),
    language: z.literal(language), collectionId: z.literal('pcol_lesson_' + requestId),
    bookTitle: z.string().min(1), lessonTitle: z.string().min(1),
    questions: z.array(question).min(1).max(count), objectiveIds: z.array(z.string()),
  }).strict().safeParse(await write({ kind: 'lessonQuiz', ...input }));
  if (result.success) {
    const { questions, objectiveIds } = result.data;
    const playable = questions.filter(q => q.type !== 'TRANSLATION');
    if (new Set(questions.map(q => q.id)).size === questions.length &&
        questions.every(q => inferLanguageFromSkillId(q.testedSkillId) === language &&
          (q.type !== 'MULTIPLE_CHOICE' || (q.options && q.options.length >= 2 && q.options.length <= 26 &&
            q.options.includes(q.correctAnswer)))) &&
        objectiveIds.length === playable.length && playable.every((q,i) => q.id === objectiveIds[i])) {
      return { ...result.data, localQuestions: playable };
    }
  }
  throw new Error('组题回执与本课或已保存的题目不符，请重试。');
}

export async function annotate(requestId: string, { documentId, ...input }: AnnotationInput) {
  const receipt = AnnotationItemSchema.extend({
    id: z.literal('ann_' + requestId), documentId: z.literal(documentId),
    userId: z.literal(DEFAULT_USER_ID), createdBy: z.literal('USER'), createdAt: z.string().datetime(),
    startOffset: z.literal(input.startOffset ?? 0), endOffset: z.literal(input.endOffset ?? 0),
  }).strict().safeParse(await write({ kind: 'annotate', requestId, documentId, input }));
  if (!receipt.success || receipt.data.kind !== input.kind || receipt.data.quote !== input.quote ||
      receipt.data.note !== (input.note || undefined) || receipt.data.pageNumber !== input.pageNumber) {
    throw new Error('批注回执与本次摘录不符，请重试。');
  }
  return receipt.data;
}

export async function savePosition(documentId: string, locator: ReadingPositionLocator, expected: string | null) {
  const raw = await write({ kind: 'savePosition', documentId, locator, expected });
  const saved = parsePosition(raw, documentId);
  if (!saved || saved['lessonId'] !== locator.lessonId ||
      (locator.page !== undefined && saved['page'] !== locator.page) ||
      (locator.viewMode !== undefined && saved['viewMode'] !== locator.viewMode)) {
    throw new Error('位置回执与当前章节不符，请重新读取。');
  }
  return saved;
}

export interface ReadingExposure {
  documentId: string;
  lessonId: string;
  language: string;
  terms: Array<{ headword: string; reading?: string }>;
}

export async function recordExposures(input: ReadingExposure) {
  const result = z.object({
    documentId: z.literal(input.documentId), lessonId: z.literal(input.lessonId),
    language: z.literal(input.language), skipped: z.boolean(), recorded: z.number().int().min(0).max(30),
  }).strict().safeParse(await write({ kind: 'recordExposures', ...input }));
  if (!result.success || result.data.recorded !== (result.data.skipped ? 0 : input.terms.length)) {
    throw new Error('相遇词回执与本章不符，请重试。');
  }
  return { recorded: result.data.recorded, skipped: result.data.skipped };
}

type ObjectiveQuestion = Pick<ExerciseSnapshot, 'exercise' | 'language'>;

type ObjectiveInput = ObjectiveQuestion & Pick<SubmitTextbookExercise,
  'requestId' | 'answer' | 'previousAttemptId' | 'timeSpentMs'> & { chapterId: string };

export async function submitObjective(documentId: string, chapterId: string, question: ObjectiveQuestion,
  submission: SubmitTextbookExercise) {
  const { requestId, exerciseId, answer, previousAttemptId, timeSpentMs } = SubmitTextbookExerciseSchema.parse(submission);
  const exercise = ExerciseSnapshotSchema.shape.exercise.parse(question.exercise);
  if (submission.preview || submission.retryAttemptId || submission.documentId !== documentId ||
      submission.chapterId !== chapterId || exercise.id !== exerciseId || exercise.printedKey === null) {
    throw new Error('作答与当前题目不符，请重新打开本章。');
  }
  const input = { requestId, chapterId, language: question.language, exercise, answer, previousAttemptId, timeSpentMs };
  const receipt = z.object({
    requestId: z.literal(requestId),
    attempt: TextbookExerciseAttemptSchema.extend({
      id: z.string().min(1), itemId: z.literal(exerciseId), temporary: z.literal(false),
      status: z.literal('GRADED'), grading: ExerciseGradeSchema, gradingErrorCode: z.null(),
      gradedAt: z.string().datetime(), submittedAt: z.string().datetime(), model: z.null(), adapter: z.null(),
      previousAttemptId: z.literal(previousAttemptId ?? null),
      submissionKind: z.literal(previousAttemptId ? 'REVISION' : 'INDEPENDENT'),
      attemptNo: previousAttemptId ? z.number().int().min(2) : z.literal(1),
      timeSpentMs: z.literal(timeSpentMs ?? null),
    }).strict(),
  }).strict().safeParse(await write({ kind: 'submitExercise', documentId, input }));
  if (receipt.success) {
    const result = receipt.data.attempt;
    const snapshot = result.snapshot;
    if (snapshot.documentId === documentId && snapshot.chapterId === chapterId && snapshot.language === question.language &&
        result.id !== previousAttemptId && result.rubricVersion === snapshot.rubricVersion &&
        JSON.stringify(snapshot.exercise) === JSON.stringify(exercise) && JSON.stringify(result.answer) === JSON.stringify(answer)) {
      return result;
    }
  }
  throw new Error('判分回执与本次作答不符，请重试原请求。');
}

export async function readGrowth(documentId: string, chapterId: string) {
  const result = TextbookGrowthResponseSchema.extend({
    documentId: z.literal(documentId), chapterId: z.literal(chapterId),
  }).strict().safeParse(await textbookRequest({ kind: 'growth', documentId, chapterId }));
  if (result.success) {
    const { history, summary } = result.data;
    if (history.every(row => !row.temporary && row.snapshot.documentId === documentId &&
        row.snapshot.chapterId === chapterId && row.snapshot.exercise.id === row.itemId &&
        row.rubricVersion === row.snapshot.rubricVersion) &&
        new Set(history.map(row => row.id)).size === history.length &&
        summary.groups.every(group => group.chapterId === chapterId) &&
        summary.independentAttempts + summary.revisionAttempts + summary.ungradedAttempts === history.length &&
        summary.groups.reduce((n, group) => n + group.samples, 0) === history.length - summary.ungradedAttempts) {
      return { history, summary };
    }
  }
  throw new Error('作答记录与当前章节不符，请重新读取。');
}
