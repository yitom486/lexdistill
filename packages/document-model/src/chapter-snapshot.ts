import { z } from 'zod';
import { SavedTextbookContentSchema } from './directory-content.js';
import { parseTextbookAST } from './textbook.js';
import { projectTextbook, savedTextbookNode, TextbookRowsSchema } from './textbook-view.js';

export const StoredChapterSnapshotSchema = z.object({
  nodeId: z.string(), readAt: z.string().datetime(), counts: SavedTextbookContentSchema.shape.counts.unwrap(),
  document: TextbookRowsSchema.extend({ kind: z.literal('stored'), owned: z.literal(true).optional() }).strict(),
}).strict();

type ChapterAssets = Pick<z.infer<typeof StoredChapterSnapshotSchema>, 'nodeId' | 'counts'> & {
  document: z.infer<typeof TextbookRowsSchema>;
};

export function matchesChapter({ nodeId, document: doc, counts }: ChapterAssets, scope: { documentId: string; chapterId: string }) {
  const groups = [doc.vocabulary.map(row => row.local), doc.grammar, doc.articles, doc.sentences, doc.exercises];
  return doc.id === scope.documentId && nodeId === scope.chapterId
    && doc.chapters.length === 1 && doc.chapters[0]?.id === nodeId
    && groups.every(rows => rows.every(row => row.chapterId === nodeId)
      && new Set(rows.map(row => row.id)).size === rows.length)
    && doc.materials.length <= 1 && doc.materials.every(row => row.chapterId === nodeId)
    && counts.lines === doc.articles.length + doc.sentences.length && counts.vocabularies === doc.vocabulary.length
    && counts.knowledgePoints === doc.grammar.length && counts.exercises === doc.exercises.length;
}

export const SavedChapterSnapshotSchema = z.union([
  StoredChapterSnapshotSchema,
  z.object({
    nodeId: z.string(), readAt: z.string().datetime(), counts: z.null(),
    document: z.object({ kind: z.literal('legacy'), id: z.string(), owned: z.literal(true).optional(), ast: z.unknown() }).strict(),
  }).strict(),
]);

/** Project only the selected chapter. Legacy books have no persisted per-chapter counts. */
export function projectSavedChapter(receipt: z.infer<typeof SavedChapterSnapshotSchema>, documentId: string, nodeId: string) {
  if (receipt.document.id !== documentId || receipt.nodeId !== nodeId ||
      (receipt.counts !== null && !matchesChapter(receipt, { documentId, chapterId: nodeId }))) {
    throw new Error('教材保存结果与当前文档不符，请重新读取。');
  }
  const doc = receipt.document;
  const ast = parseTextbookAST(doc.kind === 'legacy' ? doc.ast : projectTextbook(doc));
  if (!ast.ok) throw ast.error;
  const node = savedTextbookNode(ast.value, nodeId);
  if (!node.ok) throw node.error;
  return SavedTextbookContentSchema.parse({
    ...node.value, documentId, readAt: receipt.readAt, counts: receipt.counts,
  });
}
