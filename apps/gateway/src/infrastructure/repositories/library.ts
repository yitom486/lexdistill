import { type Result, BusinessError, err, ok } from '@lexdistill/shared';
import { createClozeStore, type CoachReader } from '../../modules/library/persistence/coach-cloze.js';
import { sourceWindows, studyCatalog, studyPoints, studySources } from '../../modules/library/persistence/study-sources.js';
import { quizQuestions, canQuizDocument } from '../../modules/library/application/textbook-lesson-quiz.js';
import type { ContentRepository, StudySourceRepository } from '../../modules/library/ports.js';
import {
  saveReadingPosition,
  getReadingPosition,
  listDocumentLessonRefs,
  reprojectDocumentSegments,
  findDocumentsMissingSegments,
  listContentSegments,
  recordAiArtifactRun,
  listAiArtifactRuns,
  type SaveKnowledgePointInput,
  createImportTask,
  updateImportTask,
  getImportTask,
  seedTextbookTocSkeleton,
  abandonChapterRequest,
  pendingChapterRequests,
  openTextbookImport,
  transitionChapterRequest,
  writeTextbookContent,
  readTextbookMaterial,
  completeTextbookChapter,
  readTextbookChapter,
  commitTextbookLesson,
  listTextbookLessonSlots,
  getTextbookAssetStats,
} from '@lexdistill/storage-sqlite';
import {
  saveKnowledgePoints,
  listKnowledgePoints,
} from '../../modules/library/persistence/knowledge-points.js';
import {
  requireOwnedDocument,
  saveDocument,
  listDocuments,
  getDocumentById,
  deleteDocument,
  saveAnnotation,
  listAnnotations,
  deleteAnnotation,
  convertAnnotationToCard,
} from '../../modules/library/persistence/documents-annotations.js';
import {
  executeTextbookPipeline,
  type TextbookPipelineInput,
} from '../../modules/library/application/textbook-pipeline.js';
import {
  importDocument,
  type DocumentImportInput,
  type DocumentImportOutput,
  type DocumentImportDeps,
} from '../../modules/library/application/document-import/document-import-service.js';
import { readSavedTextbookChapter } from '../../modules/library/application/saved-chapter.js';
import { findTextbookIdByFingerprint, inspectTextbookFingerprint } from '../../modules/library/application/textbook-inspector.js';
import type { RepoDeps } from '../persistence/repo-context.js';

type Transition = Parameters<ContentRepository['transitionChapterRequest']>;
export type NativeLesson = (scope: Transition[0], changes: Parameters<ContentRepository['commitTextbookLesson']>[1]) => ReturnType<ContentRepository['commitTextbookLesson']>;
export type NativeChapter = (request: Transition[0] & {
  change: Transition[1] | { state: 'abandoned'; acceptDuplicateCost: true };
}) => ReturnType<ContentRepository['transitionChapterRequest']>;

export type NativeTextbooks = Pick<ContentRepository,
  'readTextbookChapter' | 'getTextbookAssetStats' | 'listTextbookLessonSlots' | 'pendingChapterRequests'
  | 'requireOwnedDocument' | 'readSavedTextbookChapter' | 'findTextbookIdByFingerprint' | 'inspectTextbookFingerprint'
  | 'getReadingPosition' | 'quizQuestions'>
  & StudySourceRepository & { coach: CoachReader };
export type NativeCheckpoints = Pick<ContentRepository, 'openTextbookImport' | 'finishTextbookImport'>;

export function createLibraryRepository(deps: RepoDeps, content: () => ContentRepository & { nativeChapter?: NativeChapter; nativeCheckpoints?: NativeCheckpoints; nativeLesson?: NativeLesson; nativeTextbooks?: NativeTextbooks }) {
  const native = (user: string) => user === 'student_web_01' ? content() : undefined;
  const search: Pick<StudySourceRepository, 'studyWindows' | 'studySources' | 'studyPoints'> = {
    async studyWindows(userId, filter, query) {
      const host = native(userId)?.nativeTextbooks;
      if (host) return host.studyWindows(userId, filter, query);
      return ok(sourceWindows(deps, userId, filter, query).map(row => ({
        ...row, clippedStart: !!row.clippedStart, clippedEnd: !!row.clippedEnd,
      })));
    },
    async studySources(userId, filter, query, exact) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.studySources(userId, filter, query, exact) : ok(studySources(deps, userId, filter, query, exact));
    },
    async studyPoints(userId, filter, query) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.studyPoints(userId, filter, query) : ok(studyPoints(deps, userId, filter, query));
    },
  };
  async function studyDocument(user: string, id: string, language: string | undefined) {
    const got = await getDocumentById(deps, id);
    if (!got.ok) return got;
    const doc = got.value;
    return doc && canQuizDocument(doc, user) && (!language || doc.language === language)
      ? ok(doc)
      : err(new BusinessError('E_NOT_FOUND', '未找到文档。', 'LEARNER_STATE'));
  }
  return {
    quizQuestions(...[scope, count]: Parameters<NativeTextbooks['quizQuestions']>) {
      const host = native(scope.userId)?.nativeTextbooks;
      return host ? host.quizQuestions(scope, count) : quizQuestions(content(), scope, count);
    },
    executeTextbookPipeline(input: TextbookPipelineInput) {
      return executeTextbookPipeline(content(), input);
    },
    seedTextbookTocSkeleton: seedTextbookTocSkeleton.bind(undefined, deps),
    writeTextbookContent: writeTextbookContent.bind(undefined, deps),
    readTextbookMaterial: readTextbookMaterial.bind(undefined, deps),
    completeTextbookChapter: completeTextbookChapter.bind(undefined, deps),
    requireOwnedDocument(userId: string, documentId: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.requireOwnedDocument(userId, documentId) : requireOwnedDocument(deps, userId, documentId);
    },
    readSavedTextbookChapter(scope: Parameters<NativeTextbooks['readSavedTextbookChapter']>[0]) {
      const host = native(scope.userId)?.nativeTextbooks;
      return host ? host.readSavedTextbookChapter(scope) : readSavedTextbookChapter(content(), scope);
    },
    findTextbookIdByFingerprint(userId: string, fingerprint: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.findTextbookIdByFingerprint(userId, fingerprint) : findTextbookIdByFingerprint(content(), userId, fingerprint);
    },
    inspectTextbookFingerprint(userId: string, fingerprint: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.inspectTextbookFingerprint(userId, fingerprint) : inspectTextbookFingerprint(content(), userId, fingerprint);
    },
    readTextbookChapter(scope: Parameters<NativeTextbooks['readTextbookChapter']>[0]) {
      const host = native(scope.userId)?.nativeTextbooks;
      return host ? host.readTextbookChapter(scope) : readTextbookChapter(deps, scope);
    },
    pendingChapterRequests(userId: string, documentId: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.pendingChapterRequests(userId, documentId) : pendingChapterRequests(deps, userId, documentId);
    },
    abandonChapterRequest({ acceptDuplicateCost, ...attempt }: Parameters<ContentRepository['abandonChapterRequest']>[0]) {
      const write = native(attempt.userId)?.nativeChapter;
      return write ? write({ ...attempt, change: { state: 'abandoned', acceptDuplicateCost } })
        : abandonChapterRequest(deps, attempt);
    },
    openTextbookImport(input: Parameters<NativeCheckpoints['openTextbookImport']>[0]) {
      const host = native(input.userId)?.nativeCheckpoints;
      return host ? host.openTextbookImport(input) : openTextbookImport(deps, input);
    },
    finishTextbookImport(input: Parameters<NativeCheckpoints['finishTextbookImport']>[0]) {
      const host = native(input.userId)?.nativeCheckpoints;
      if (host) return host.finishTextbookImport(input);
      const { status, documentId, lessons, error } = input;
      return updateImportTask(deps, input.taskId, { status, documentId,
        ...(lessons !== undefined ? { lessons } : {}), ...(error !== undefined ? { error } : {}) });
    },
    transitionChapterRequest(...[attempt, change]: Transition) {
      const write = native(attempt.userId)?.nativeChapter;
      return write ? write({ ...attempt, change }) : transitionChapterRequest(deps, attempt, change);
    },
    commitTextbookLesson(...[scope, changes]: Parameters<ContentRepository['commitTextbookLesson']>) {
      const write = native(scope.userId)?.nativeLesson;
      if (write && 'taskId' in scope) return write(scope, changes);
      return commitTextbookLesson(deps, scope, changes);
    },
    listTextbookLessonSlots(documentId: string, userId: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.listTextbookLessonSlots(documentId, userId) : listTextbookLessonSlots(deps, documentId, userId);
    },
    getTextbookAssetStats(documentId: string, userId: string) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.getTextbookAssetStats(documentId, userId) : getTextbookAssetStats(deps, documentId);
    },
    async reprojectDocumentSegments(
      userId: string,
      documentId: string
    ): Promise<Result<{ inserted: number; skipped: number }, BusinessError>> {
      return reprojectDocumentSegments(deps, { userId, documentId });
    },
    findDocumentsMissingSegments: findDocumentsMissingSegments.bind(undefined, deps),
    listContentSegments: listContentSegments.bind(undefined, deps),
    async saveKnowledgePoints(input: {
      documentId: string;
      lessonId: string;
      points: SaveKnowledgePointInput[];
    }): Promise<Result<{ saved: number; updated: number }, BusinessError>> {
      return saveKnowledgePoints(deps, input.documentId, input.lessonId, input.points);
    },
    listKnowledgePoints: listKnowledgePoints.bind(undefined, deps),
    recordAiArtifactRun: recordAiArtifactRun.bind(undefined, deps),
    listAiArtifactRuns: listAiArtifactRuns.bind(undefined, deps),
    saveReadingPosition: saveReadingPosition.bind(undefined, deps),
    getReadingPosition(userId: string, documentId: string) {
      const host = native(userId.trim())?.nativeTextbooks;
      return host ? host.getReadingPosition(userId.trim(), documentId.trim()) : getReadingPosition(deps, userId, documentId);
    },
    listDocumentLessonRefs: listDocumentLessonRefs.bind(undefined, deps),
    saveDocument: saveDocument.bind(undefined, deps),
    coachCloze: createClozeStore(deps, search, user => native(user)?.nativeTextbooks?.coach),
    ...search,
    async studyCatalog(...[userId, filter]: Parameters<NativeTextbooks['studyCatalog']>) {
      const host = native(userId)?.nativeTextbooks;
      return host ? host.studyCatalog(userId, filter) : ok(studyCatalog(deps, userId, filter));
    },
    async studySlice(...[userId, input]: Parameters<NativeTextbooks['studySlice']>) {
      const host = native(userId)?.nativeTextbooks;
      if (host) return host.studySlice(userId, input);
      const doc = await studyDocument(userId, input.documentId, input.language);
      return doc.ok ? ok(doc.value.content.slice(input.start, input.end)) : doc;
    },
    async studyAnnotations(...[userId, input]: Parameters<NativeTextbooks['studyAnnotations']>) {
      const host = native(userId)?.nativeTextbooks;
      if (host) return host.studyAnnotations(userId, input);
      const doc = await studyDocument(userId, input.documentId, input.language);
      if (!doc.ok) return doc;
      const notes = await listAnnotations(deps, input.documentId, userId);
      return notes.ok ? ok(notes.value.slice(input.offset, input.offset + input.limit)) : notes;
    },
    listDocuments: listDocuments.bind(undefined, deps),
    getDocumentById: getDocumentById.bind(undefined, deps),
    deleteDocument: deleteDocument.bind(undefined, deps),
    createImportTask: createImportTask.bind(undefined, deps),
    updateImportTask: updateImportTask.bind(undefined, deps),
    getImportTask: getImportTask.bind(undefined, deps),
    async importDocumentFile(
      input: DocumentImportInput,
      readers?: DocumentImportDeps
    ): Promise<Result<DocumentImportOutput, BusinessError>> {
      return importDocument(deps, readers ?? {}, input);
    },
    saveAnnotation: saveAnnotation.bind(undefined, deps),
    listAnnotations: listAnnotations.bind(undefined, deps),
    deleteAnnotation: deleteAnnotation.bind(undefined, deps),
    convertAnnotationToCard: convertAnnotationToCard.bind(undefined, deps),
  };
}
