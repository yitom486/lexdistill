import { savedTextbookNode, SavedTextbookContentSchema, TextbookASTSchema, type SavedTextbookContent } from '@lexdistill/document-model';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { ContentRepository } from '../ports.js';

/** Standalone Gateway documents can have either an older AST or relational content. */
export async function readSavedTextbookChapter(repo: ContentRepository,
  { userId, documentId, chapterId }: Parameters<ContentRepository['readSavedTextbookChapter']>[0],
): Promise<Result<SavedTextbookContent, BusinessError>> {
  const document = await repo.getDocumentById(documentId);
  if (!document.ok) return err(document.error);
  if (!document.value || document.value.userId !== userId) return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的教材', 'LEARNER_STATE'));
  let stored: unknown = null;
  try { stored = JSON.parse(document.value.astJson ?? 'null'); } catch { /* 下方统一返回业务错误。 */ }
  const ast = TextbookASTSchema.safeParse(stored);
  if (!ast.success) return err(new BusinessError('E_INVALID_TEXTBOOK_AST', '教材保存底稿无法读取', 'VALIDATION'));
  const node = savedTextbookNode(ast.data, chapterId);
  if (!node.ok) return err(node.error);
  const stats = await repo.getTextbookAssetStats(document.value.id, userId);
  if (!stats.ok) return err(stats.error);
  const counts = stats.value.lessonDetails.find(item => item.lessonId === node.value.nodeId);
  return ok(SavedTextbookContentSchema.parse({
    ...node.value, documentId: document.value.id, readAt: new Date().toISOString(),
    counts: counts ? { lines: counts.lineCount, vocabularies: counts.vocabCount, knowledgePoints: counts.grammarCount, exercises: counts.exerciseCount } : null,
  }));
}
