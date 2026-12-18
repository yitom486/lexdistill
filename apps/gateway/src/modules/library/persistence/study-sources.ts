import { and, desc, eq, or, sql } from 'drizzle-orm';
import { documents } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import type { StudySource, StudySourceFilter } from '../ports.js';

export const visibleDocuments = (userId: string) =>
  or(eq(documents.userId, userId), eq(documents.sourceKind, 'curriculum_textbook'));

function scope(userId: string, filter: StudySourceFilter) {
  return and(visibleDocuments(userId),
    filter.language ? eq(documents.language, filter.language) : undefined,
    filter.sourceKind ? eq(documents.sourceKind, filter.sourceKind) : undefined,
    filter.documentId ? eq(documents.id, filter.documentId) : undefined);
}

// Never construct full textbook views or send the book's AST and answer keys in a catalog.
export function studyCatalog({ db }: RepoDeps, userId: string, filter: StudySourceFilter) {
  return db.select({ id: documents.id, title: documents.title, language: documents.language,
    sourceKind: documents.sourceKind, updatedAt: documents.updatedAt })
    .from(documents).where(scope(userId, filter))
    .orderBy(desc(documents.updatedAt), documents.id).limit(filter.limit).offset(filter.offset).all();
}

// Literal substring search works for unsegmented scripts and treats SQL wildcards as text.
// Read the current article/knowledge rows so revisions never rely on stale search projections.
export function studySources({ db }: RepoDeps, userId: string, filter: StudySourceFilter, query: string, exact = false) {
  const needle = exact ? sql`instr(body, ${query})` : sql`instr(lower(body), lower(${query}))`;
  return db.all<StudySource>(sql`
    WITH visible AS (
      SELECT id, title, language, source_kind, updated_at FROM documents WHERE ${scope(userId, filter)}
    ), sources(doc, chapter, kind, ref, body) AS (
      SELECT d.id, NULL, 'document', d.id, d.content FROM documents d JOIN visible v ON v.id = d.id
      UNION ALL
      SELECT a.document_id, a.chapter_id, 'article', a.id, a.text
        FROM textbook_articles a JOIN visible v ON v.id = a.document_id
      UNION ALL
      SELECT s.document_id, s.chapter_id, 'sentence', s.id, s.text
        FROM textbook_sentences s JOIN visible v ON v.id = s.document_id
      UNION ALL
      SELECT k.document_id, k.chapter_id, 'knowledge', k.id, k.title || char(10) || k.explanation
        FROM textbook_knowledge k JOIN visible v ON v.id = k.document_id
    )
    SELECT v.id AS documentId, v.title, v.language, v.source_kind AS sourceKind,
           s.chapter AS chapterId, s.kind, s.ref, substr(body, max(1, ${needle} - 100), 540) AS excerpt
    FROM sources s JOIN visible v ON v.id = s.doc
    WHERE ${needle} > 0
    ORDER BY v.updated_at DESC, v.id, s.kind, s.ref
    LIMIT ${filter.limit} OFFSET ${filter.offset}`);
}
