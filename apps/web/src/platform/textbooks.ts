import { z } from 'zod';
import {
  projectTextbook, TextbookRowsSchema, parseTextbookAST, projectSavedChapter, SavedChapterSnapshotSchema,
} from '@lexdistill/document-model';
import { convertAstToTextbookBook } from '../components/importer/textbook-converter.js';

export const documentSchema = z.discriminatedUnion('kind', [
  TextbookRowsSchema.extend({ owned: z.boolean().optional(), kind: z.literal('stored') }),
  z.object({ id: z.string(), owned: z.boolean().optional(), kind: z.literal('legacy'),
    textImport: z.object({ kind: z.enum(['text', 'epub', 'mobi', 'pdftext', 'pdfscan', 'url']).optional(), taskId: z.string().min(1), filename: z.string().min(1), lessons: z.number().int().positive(),
      createdAt: z.string().datetime() }).strict().optional(),
    ast: z.object({ lessons: z.array(z.unknown()) }).passthrough() }),
]);

export function parseDocument(doc: z.infer<typeof documentSchema>) {
  return parseTextbookAST(doc.kind === 'legacy' ? doc.ast : projectTextbook(doc));
}

export function readBooks(data: unknown) {
  return documentSchema.array().parse(data).flatMap(doc => {
    const ast = parseDocument(doc);
    if (!ast.ok) {
      if (doc.kind === 'legacy') return [];
      throw ast.error;
    }
    try {
      const textImport = doc.kind === 'legacy' && doc.owned ? doc.textImport : undefined;
      return [{ ...convertAstToTextbookBook(ast.value), documentId: doc.id, owned: doc.owned === true,
        canPractice: doc.owned === true && doc.kind === 'stored', textImport }];
    } catch (error) {
      if (doc.kind === 'legacy') return [];
      throw error;
    }
  });
}

export function readChapter(data: unknown, documentId: string, nodeId: string) {
  return projectSavedChapter(SavedChapterSnapshotSchema.parse(data), documentId, nodeId);
}
