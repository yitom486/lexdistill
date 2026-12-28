import { and, count, eq } from 'drizzle-orm';
import { projectTextbook, type TextbookAST } from '@lexdistill/document-model';
import { BusinessError, err, nowIso, ok, translateToBusinessError, type Result } from '@lexdistill/shared';
import type { DrizzleDb } from '../../connection.js';
import { documents, globalVocabulary, textbookVocabulary, textbookKnowledge, textbookArticles, textbookSentences, textbookExerciseItems, textbookMaterials } from '../../schema.js';
import { ChapterManifestSchema, getBoundChapter, type TextbookScope } from './textbook-content.js';
import type { TextbookAssetStats } from './toc-skeleton.js';
export interface CommitLessonKnowledgeOutput {
  documentId: string; lessonId: string;
  stats: { vocabCount: number; grammarCount: number; exerciseCount: number; hasPassage: boolean };
  allLessonsReady: boolean;
}

type Tx = Parameters<Parameters<DrizzleDb['transaction']>[0]>[0];
const contentTables = [textbookVocabulary, textbookKnowledge, textbookArticles, textbookSentences, textbookExerciseItems] as const;

export function textbookStatsInTx(tx: Tx, documentId: string): TextbookAssetStats {
  const doc = tx.select().from(documents).where(eq(documents.id, documentId)).get();
  const chapters = doc?.chaptersJson ? ChapterManifestSchema.parse(JSON.parse(doc.chaptersJson)) : [];
  const counts = contentTables.map(table => new Map(tx.select({ chapterId: table.chapterId, n: count() }).from(table)
    .where(eq(table.documentId, documentId)).groupBy(table.chapterId).all().map(row => [row.chapterId, row.n])));
  const lessonDetails = chapters.map(chapter => ({
    lessonId: chapter.id, title: chapter.title, status: chapter.status,
    vocabCount: counts[0]?.get(chapter.id) ?? 0, grammarCount: counts[1]?.get(chapter.id) ?? 0,
    lineCount: (counts[2]?.get(chapter.id) ?? 0) + (counts[3]?.get(chapter.id) ?? 0),
    exerciseCount: counts[4]?.get(chapter.id) ?? 0,
    hasPassage: (counts[2]?.get(chapter.id) ?? 0) + (counts[3]?.get(chapter.id) ?? 0) > 0,
    hasPreview: false, hasSummary: false,
  }));
  return { documentId, lessons: chapters.length, readyLessons: chapters.filter(chapter => chapter.status === 'ready').length,
    vocab: lessonDetails.reduce((n,row) => n+row.vocabCount,0), grammar: lessonDetails.reduce((n,row) => n+row.grammarCount,0),
    lines: lessonDetails.reduce((n,row) => n+row.lineCount,0), exercises: lessonDetails.reduce((n,row) => n+row.exerciseCount,0),
    passageLessons: lessonDetails.filter(row => row.hasPassage).length, lessonDetails };
}

/** Public reading representation only; never persisted as a second content source. */
export function textbookViewInTx(tx: Tx, documentId: string): TextbookAST | null {
  const doc = tx.select().from(documents).where(eq(documents.id, documentId)).get();
  if (!doc?.chaptersJson) return null;
  const chapters = ChapterManifestSchema.parse(JSON.parse(doc.chaptersJson));
  const vocabulary = tx.select({ local: textbookVocabulary, global: globalVocabulary }).from(textbookVocabulary)
    .innerJoin(globalVocabulary, eq(textbookVocabulary.vocabularyId, globalVocabulary.id)).where(eq(textbookVocabulary.documentId, documentId)).orderBy(textbookVocabulary.ord).all();
  const grammar = tx.select().from(textbookKnowledge).where(eq(textbookKnowledge.documentId, documentId)).orderBy(textbookKnowledge.ord).all();
  const articles = tx.select().from(textbookArticles).where(eq(textbookArticles.documentId, documentId)).orderBy(textbookArticles.ord).all();
  const sentences = tx.select().from(textbookSentences).where(eq(textbookSentences.documentId, documentId)).orderBy(textbookSentences.ord).all();
  const exercises = tx.select().from(textbookExerciseItems).where(eq(textbookExerciseItems.documentId, documentId)).orderBy(textbookExerciseItems.ord).all();
  const materials = tx.select().from(textbookMaterials).where(eq(textbookMaterials.documentId, documentId)).all();
  return projectTextbook({ ...doc, chapters, vocabulary, grammar, articles, sentences, exercises, materials });
}

export async function completeTextbookChapter(deps: { db: DrizzleDb }, scope: TextbookScope): Promise<Result<CommitLessonKnowledgeOutput, BusinessError>> {
  try {
    return ok(deps.db.transaction(tx => {
      return completeTextbookChapterInTx(tx, scope);
    }));
  } catch (cause) { return err(cause instanceof BusinessError ? cause : translateToBusinessError(cause, { category: 'DATABASE', fallbackMessage: '章节完成状态保存失败，可重试' })); }
}

export function completeTextbookChapterInTx(tx: Tx, scope: TextbookScope): CommitLessonKnowledgeOutput {
      const { manifest } = getBoundChapter(tx, scope);
      const stats = textbookStatsInTx(tx, scope.documentId);
      const chapter = stats.lessonDetails.find(item => item.lessonId === scope.chapterId)!;
      const material = tx.select().from(textbookMaterials).where(and(eq(textbookMaterials.documentId, scope.documentId), eq(textbookMaterials.chapterId, scope.chapterId))).get();
      if (!chapter.lineCount && !chapter.vocabCount && !chapter.grammarCount && !chapter.exerciseCount && !material?.text.trim()) throw new BusinessError('E_CONTENT_MISSING', '本章还没有保存任何内容', 'VALIDATION', true);
      const next = manifest.map(item => item.id === scope.chapterId ? { ...item, status: 'ready' as const } : item);
      tx.update(documents).set({ chaptersJson: JSON.stringify(next), updatedAt: nowIso() }).where(eq(documents.id, scope.documentId)).run();
      return { documentId: scope.documentId, lessonId: scope.chapterId, stats: { vocabCount: chapter.vocabCount, grammarCount: chapter.grammarCount, exerciseCount: chapter.exerciseCount, hasPassage: chapter.hasPassage }, allLessonsReady: next.every(item => item.status === 'ready') };
}
