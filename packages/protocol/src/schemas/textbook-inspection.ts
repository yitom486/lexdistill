import { z } from 'zod';

/**
 * 教材预检就绪状态契约（服务端权威诊断结果）。
 *
 * - ready: 已登记目录内的课次均已就绪；各类内容是否存在须逐课核对，不能推断原书完整覆盖；
 * - partial: 本地数据库已包含部分课次或骨架，可断点恢复或直接精读已有课次；
 * - not_imported: 当前文件指纹没有匹配的导入记录。
 */
export const TextbookInspectionStatusSchema = z.enum([
  'ready',
  'partial',
  'not_imported',
]);
export type TextbookInspectionStatus = z.infer<typeof TextbookInspectionStatusSchema>;

export const TextbookInspectionDocSummarySchema = z.object({
  documentId: z.string(),
  title: z.string(),
  displayTitle: z.string(),
  sourceKind: z.string(),
  lessonCount: z.number().int().nonnegative(),
  readyLessonCount: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  vocabCount: z.number().int().nonnegative(),
  grammarCount: z.number().int().nonnegative(),
  exerciseCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
  hasShreddedAssets: z.boolean(),
  matchKind: z.literal('file'),
  outlineConfirmed: z.boolean(),
  passageLessonCount: z.number().int().nonnegative(),
  lessonDetails: z.array(z.object({
    lessonId: z.string(),
    title: z.string(),
    status: z.enum(['pending', 'ready', 'failed']),
    hasPassage: z.boolean(),
    lineCount: z.number().int().nonnegative(),
    vocabCount: z.number().int().nonnegative(),
    grammarCount: z.number().int().nonnegative(),
    exerciseCount: z.number().int().nonnegative(),
    hasPreview: z.boolean(),
    hasSummary: z.boolean(),
  })),
});
export type TextbookInspectionDocSummary = z.infer<typeof TextbookInspectionDocSummarySchema>;

export const TextbookInspectionResultSchema = z.object({
  status: TextbookInspectionStatusSchema,
  canDirectlyUse: z.boolean(),
  matchedDocument: TextbookInspectionDocSummarySchema.optional(),
  summary: z.string(),
});
export type TextbookInspectionResult = z.infer<typeof TextbookInspectionResultSchema>;

// A receipt must describe exactly the rows being shown, even when no chapter has a passage.
function consistent(result: TextbookInspectionResult) {
  const book = result.matchedDocument;
  if (!result.summary.trim()) return false;
  if (!book) return result.status === 'not_imported' && !result.canDirectlyUse;
  const rows = book.lessonDetails;
  if (!book.documentId.trim() || rows.length !== book.lessonCount ||
      new Set(rows.map(row => row.lessonId)).size !== rows.length ||
      rows.some(row => !row.lessonId.trim() || row.hasPassage !== (row.lineCount > 0))) return false;
  const counts = ['lineCount', 'vocabCount', 'grammarCount', 'exerciseCount'] as const;
  if (counts.some(key => !Number.isSafeInteger(book[key]) ||
      book[key] !== rows.reduce((sum, row) => sum + row[key], 0))) return false;
  const ready = rows.filter(row => row.status === 'ready').length;
  const hasAssets = counts.some(key => book[key] > 0);
  const complete = book.outlineConfirmed && rows.length > 0 && ready === rows.length;
  return ready === book.readyLessonCount && book.passageLessonCount === rows.filter(row => row.hasPassage).length &&
    result.canDirectlyUse === hasAssets && book.hasShreddedAssets === hasAssets &&
    result.status === (complete ? 'ready' : 'partial');
}

export const VerifiedTextbookInspectionSchema = TextbookInspectionResultSchema.refine(consistent);
