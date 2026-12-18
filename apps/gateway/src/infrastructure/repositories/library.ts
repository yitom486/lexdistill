import { type Result, BusinessError } from '@lexdistill/shared';
import { createClozeStore } from '../../modules/library/persistence/coach-cloze.js';
import { studyCatalog, studyPoints, studySources } from '../../modules/library/persistence/study-sources.js';
import type { ContentRepository } from '../../modules/library/ports.js';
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
import type { RepoDeps } from '../persistence/repo-context.js';

export function createLibraryRepository(deps: RepoDeps, content: () => ContentRepository) {
  return {
    executeTextbookPipeline(input: TextbookPipelineInput) {
      return executeTextbookPipeline(content(), input);
    },
    seedTextbookTocSkeleton: seedTextbookTocSkeleton.bind(undefined, deps),
    writeTextbookContent: writeTextbookContent.bind(undefined, deps),
    readTextbookMaterial: readTextbookMaterial.bind(undefined, deps),
    completeTextbookChapter: completeTextbookChapter.bind(undefined, deps),
    readTextbookChapter: readTextbookChapter.bind(undefined, deps),
    pendingChapterRequests: pendingChapterRequests.bind(undefined, deps),
    abandonChapterRequest: abandonChapterRequest.bind(undefined, deps),
    openTextbookImport: openTextbookImport.bind(undefined, deps),
    transitionChapterRequest: transitionChapterRequest.bind(undefined, deps),
    commitTextbookLesson: commitTextbookLesson.bind(undefined, deps),
    listTextbookLessonSlots: listTextbookLessonSlots.bind(undefined, deps),
    getTextbookAssetStats: getTextbookAssetStats.bind(undefined, deps),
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
    getReadingPosition: getReadingPosition.bind(undefined, deps),
    listDocumentLessonRefs: listDocumentLessonRefs.bind(undefined, deps),
    saveDocument: saveDocument.bind(undefined, deps),
    coachCloze: createClozeStore(deps),
    studyPoints: studyPoints.bind(undefined, deps),
    studyCatalog: studyCatalog.bind(undefined, deps),
    studySources: studySources.bind(undefined, deps),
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
