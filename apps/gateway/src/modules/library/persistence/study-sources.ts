import { and, desc, eq, or, sql } from 'drizzle-orm';
import { documents } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import type { StudyPoint, StudySource, StudySourceFilter } from '../ports.js';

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
export function studySources(deps: RepoDeps, userId: string, filter: StudySourceFilter, query: string, exact = false) {
  return querySources(deps, userId, filter, query, exact, false);
}

export function sourceWindows(deps: RepoDeps, userId: string, filter: StudySourceFilter, query: string) {
  return querySources(deps, userId, filter, query, false, true);
}

// Wider windows for sentence selection. Never turn a truncated fragment into an original sentence.
function querySources<Window extends boolean>({ db }: RepoDeps, userId: string, filter: StudySourceFilter,
  query: string, exact: boolean, window: Window) {
  type Row = Window extends true ? StudySource & { clippedStart: number; clippedEnd: number } : StudySource;
  const before = window ? 360 : 100;
  const size = window ? 1080 : 540;
  const needle = exact ? sql`instr(body, ${query})` : sql`instr(lower(body), lower(${query}))`;
  const start = sql`max(1, ${needle} - ${before})`;
  const edges = window ? sql`, ${start} > 1 AS clippedStart, length(substr(body, ${start} + ${size}, 1)) > 0 AS clippedEnd` : sql``;
  return db.all<Row>(sql`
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
           s.chapter AS chapterId, s.kind, s.ref, substr(body, ${start}, ${size}) AS excerpt ${edges}
    FROM sources s JOIN visible v ON v.id = s.doc
    WHERE ${needle} > 0
    ORDER BY v.updated_at DESC, v.id, s.kind, s.ref
    LIMIT ${filter.limit} OFFSET ${filter.offset}`);
}

// Join examples only within the same lesson and require literal evidence.
// Same-chapter proximity alone is not evidence of the same knowledge point.
export function studyPoints({ db }: RepoDeps, userId: string, filter: StudySourceFilter, query = ''): StudyPoint[] {
  const rows = db.all<Omit<StudyPoint, 'examples'>>(sql`
    WITH visible AS (
      SELECT id, title, updated_at FROM documents WHERE ${scope(userId, filter)}
    )
    SELECT v.id AS documentId, v.title AS documentTitle, k.chapter_id AS chapterId, k.id AS ref,
      substr(k.title,1,120) AS title, substr(k.explanation,1,420) AS explanation
    FROM textbook_knowledge k JOIN visible v ON k.document_id=v.id
    WHERE instr(lower(k.title),lower(${query})) OR instr(lower(k.explanation),lower(${query}))
    ORDER BY v.updated_at DESC, v.id, k.chapter_id, k.id LIMIT ${filter.limit} OFFSET ${filter.offset}`);
  return rows.map(point => {
    const needle = point.title.trim() || query;
    const examples = !needle ? [] : db.all<{ ref: string; quote: string }>(sql`
      SELECT id AS ref, text AS quote FROM textbook_sentences
      WHERE document_id=${point.documentId} AND chapter_id=${point.chapterId}
        AND length(text) BETWEEN 3 AND 360 AND instr(lower(text),lower(${needle}))
      ORDER BY id LIMIT 3`);
    return { ...point, examples };
  });
}
