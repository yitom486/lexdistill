import type { Result, BusinessError } from '@lexdistill/shared';
import type { AdaptiveKanaQueueOptions } from '@lexdistill/learner-core';
import type {
  DocumentItem, TextbookInspectionResult,
  Flashcard,
  AnnotationItem,
  GeneratedQuestion,
  KanaItem,
  HangulItem,
  HangulScriptType,
  ReadingPassageSet,
  ReadingReceipt, ReadingReview, SubmitReadingReview,
  SubmitReadingPractice,
} from '@lexdistill/protocol';
import type { ChapterAttempt, TextbookImportPlan, TextbookCheckpoint, TextbookScope } from '@lexdistill/storage-sqlite';
import type { SavedTextbookContent, PendingChapter, TextbookLearningContent, TextbookContentChange } from '@lexdistill/document-model';
import type { ImportTask, ImportTaskStatus } from '@lexdistill/storage-sqlite';
import type {
  DocumentImportInput,
  DocumentImportOutput,
  DocumentImportDeps,
} from './application/document-import/document-import-service.js';
import type { ReadingPosition } from '@lexdistill/storage-sqlite';
import type {
  SaveKnowledgePointInput,
  KnowledgePoint,
  SeedTocSkeletonInput,
  SavedTocSkeleton,
  CommitLessonKnowledgeOutput,
  TextbookLessonSlotItem,
  TextbookAssetStats,
} from '@lexdistill/storage-sqlite';
import type {
  TextbookPipelineInput,
  TextbookPipelineOutput,
} from './application/textbook-pipeline.js';

export type FinishTextbookImport = Pick<TextbookImportPlan, 'userId' | 'documentId' | 'inputVersion'> & {
  taskId: string;
  status: 'done' | 'failed';
  lessons?: number;
  error?: string;
};

/**
 * M1-2 内容（content）领域仓储能力契约（文档/教材/课程底座/导入任务）。
 *
 * - 方法签名与 DrizzleLearnerRepository 实现逐字对齐（`implements` 编译期锁定）；
 * - 只收上层实际消费的高层方法，不含 raw 句柄、drizzle 直连与测试探针；
 * - 课程类方法（completeLesson/listLessons 等）仍由 curriculum 路由经具体类调用，
 *   所有权归属 M5 再定，本契约暂不收录。
 */
export interface ContentRepository {
  quizQuestions(scope: TextbookScope, count: number): Promise<Result<{
    bookTitle: string; lessonTitle: string; questions: GeneratedQuestion[];
  }, BusinessError>>;
  requireOwnedDocument(userId: string, documentId: string): Promise<Result<void, BusinessError>>;
  readSavedTextbookChapter(scope: TextbookScope): Promise<Result<SavedTextbookContent, BusinessError>>;
  inspectTextbookFingerprint(userId: string, fingerprint: string): Promise<Result<TextbookInspectionResult, BusinessError>>;
  findTextbookIdByFingerprint(userId: string, fingerprint: string): Promise<Result<string | null, BusinessError>>;
  readTextbookChapter(scope: TextbookScope): Promise<Result<TextbookLearningContent, BusinessError>>;
  pendingChapterRequests(userId: string, documentId: string): Promise<Result<PendingChapter[], BusinessError>>;
  abandonChapterRequest(attempt: ChapterAttempt & { acceptDuplicateCost: true }): Promise<Result<void, BusinessError>>;
  finishTextbookImport(input: FinishTextbookImport): Promise<Result<ImportTask, BusinessError>>;
  openTextbookImport(input: TextbookImportPlan): Promise<Result<TextbookCheckpoint, BusinessError>>;
  transitionChapterRequest(attempt: ChapterAttempt, change: { state: 'pending'; maxAttempts: number } | { state: 'settled' }): Promise<Result<void, BusinessError>>;
  commitTextbookLesson(scope: TextbookScope | ChapterAttempt, changes: readonly TextbookContentChange[]): Promise<Result<CommitLessonKnowledgeOutput, BusinessError>>;
  executeTextbookPipeline(
    input: TextbookPipelineInput
  ): Promise<Result<TextbookPipelineOutput, BusinessError>>;
  seedTextbookTocSkeleton(
    input: SeedTocSkeletonInput
  ): Promise<Result<SavedTocSkeleton, BusinessError>>;
  listTextbookLessonSlots(
    documentId: string, userId: string
  ): Promise<Result<TextbookLessonSlotItem[], BusinessError>>;
  getTextbookAssetStats(
    documentId: string, userId: string
  ): Promise<Result<TextbookAssetStats, BusinessError>>;
  getDocumentById(id: string): Promise<Result<DocumentItem | null, BusinessError>>;
  saveDocument(doc: DocumentItem): Promise<Result<DocumentItem, BusinessError>>;
  listDocuments(
    userId: string,
    sourceKind?: string
  ): Promise<Result<DocumentItem[], BusinessError>>;
  deleteDocument(id: string, userId: string): Promise<Result<void, BusinessError>>;
  createImportTask(input: {
    userId: string;
    sourceKind: ImportTask['sourceKind'];
    filename: string;
  }): Promise<Result<ImportTask, BusinessError>>;
  updateImportTask(
    id: string,
    patch: { status: ImportTaskStatus; documentId?: string; lessons?: number; error?: string }
  ): Promise<Result<ImportTask, BusinessError>>;
  getImportTask(id: string): Promise<ImportTask | undefined>;
  importDocumentFile(
    input: DocumentImportInput,
    readers?: DocumentImportDeps
  ): Promise<Result<DocumentImportOutput, BusinessError>>;
  saveAnnotation(ann: AnnotationItem): Promise<Result<AnnotationItem, BusinessError>>;
  listAnnotations(
    documentId: string,
    userId: string
  ): Promise<Result<AnnotationItem[], BusinessError>>;
  deleteAnnotation(
    annotationId: string,
    userId: string
  ): Promise<Result<void, BusinessError>>;
  convertAnnotationToCard(
    annotationId: string,
    userId: string,
    cardData: {
      front: string;
      back: string;
      tag?: string | undefined;
      pos?: string | undefined;
      phonetic?: string | undefined;
    }
  ): Promise<Result<Flashcard, BusinessError>>;
  listDocumentLessonRefs(documentId: string): Promise<Result<string[], BusinessError>>;
  saveKnowledgePoints(input: {
    documentId: string;
    lessonId: string;
    points: SaveKnowledgePointInput[];
  }): Promise<Result<{ saved: number; updated: number }, BusinessError>>;
  listKnowledgePoints(
    documentId: string,
    lessonId?: string
  ): Promise<Result<KnowledgePoint[], BusinessError>>;
  saveReadingPosition(
    userId: string,
    documentId: string,
    locator: unknown
  ): Promise<Result<ReadingPosition, BusinessError>>;
  getReadingPosition(
    userId: string,
    documentId: string
  ): Promise<Result<ReadingPosition | null, BusinessError>>;
  getAdaptiveKanaQueue(
    userId: string,
    options?: AdaptiveKanaQueueOptions
  ): Promise<Result<KanaItem[], BusinessError>>;
  getCurriculumHangul(type?: string): Promise<Result<HangulItem[], BusinessError>>;
  getCurriculumKana(type?: string): Promise<Result<KanaItem[], BusinessError>>;
  listReadingSets(
    userId: string,
    origin?: 'ai' | 'news' | 'user_import',
    language?: 'JA' | 'EN' | 'KO'
  ): Promise<Result<ReadingPassageSet[], BusinessError>>;
  saveReadingSet(
    userId: string,
    set: ReadingPassageSet
  ): Promise<Result<ReadingPassageSet, BusinessError>>;
  recordKanaPractice(
    userId: string,
    kanaId: string,
    isCorrect: boolean,
    scriptType?: 'HIRAGANA' | 'KATAKANA' | 'ROMAJI'
  ): Promise<Result<{ proficiency: number }, BusinessError>>;
  recordHangulPractice(
    userId: string,
    hangulId: string,
    isCorrect: boolean,
    scriptType?: HangulScriptType
  ): Promise<Result<{ proficiency: number }, BusinessError>>;
  recordReadingReview(userId: string, input: SubmitReadingReview): Result<ReadingReview, BusinessError>;
  recordReadingPractice(
    userId: string,
    input: SubmitReadingPractice
  ): Promise<Result<ReadingReceipt, BusinessError>>;
}

export type {
  SeedTocSkeletonInput,
  SavedTocSkeleton,
  CommitLessonKnowledgeOutput,
  TextbookPipelineInput,
  TextbookPipelineOutput,
};

export interface StudySourceFilter {
  language: string | undefined;
  documentId: string | undefined;
  sourceKind: string | undefined;
  limit: number;
  offset: number;
}

export interface StudyCatalogItem {
  id: string;
  title: string;
  language: string;
  sourceKind: string;
  updatedAt: string;
}

export interface StudySource {
  documentId: string;
  title: string;
  language: string;
  sourceKind: string;
  chapterId: string | null;
  kind: 'document' | 'article' | 'sentence' | 'knowledge';
  ref: string;
  excerpt: string;
}

export interface StudyPoint {
  documentId: string;
  documentTitle: string;
  chapterId: string;
  ref: string;
  title: string;
  explanation: string;
  examples: { ref: string; quote: string }[];
}

export interface StudyDocument {
  documentId: string;
  language: string | undefined;
}

export interface StudyWindow extends StudySource {
  clippedStart: boolean;
  clippedEnd: boolean;
}

export interface StudySourceRepository {
  studyPoints(userId: string, filter: StudySourceFilter, query?: string): Promise<Result<StudyPoint[], BusinessError>>;
  studyWindows(userId: string, filter: StudySourceFilter, query: string): Promise<Result<StudyWindow[], BusinessError>>;
  studyCatalog(userId: string, filter: StudySourceFilter): Promise<Result<StudyCatalogItem[], BusinessError>>;
  studySlice(userId: string, input: StudyDocument & { start: number; end: number }): Promise<Result<string, BusinessError>>;
  studyAnnotations(userId: string, input: StudyDocument & { limit: number; offset: number }): Promise<Result<AnnotationItem[], BusinessError>>;
  studySources(userId: string, filter: StudySourceFilter, query: string, exact?: boolean): Promise<Result<StudySource[], BusinessError>>;
}
