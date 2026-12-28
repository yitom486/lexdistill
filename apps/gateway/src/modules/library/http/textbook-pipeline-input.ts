import { checkNewSmartSource, smartProof } from '../application/smart-outline.js';
import type { ContentRepository } from '../ports.js';
import { z } from 'zod';
import { TextbookPipelineSettingsSchema, TocEntrySchema } from '@lexdistill/document-model';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import { readLocalPdfFile } from '../application/pdf-import/local-file.js';
import type { TextbookPipelineInput } from '../application/textbook-pipeline.js';

const PipelineRequestSchema = TextbookPipelineSettingsSchema.extend({
  smartToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  traceId: z.string().min(1).optional(),
  documentId: z.string().optional(),
  title: z.string().min(1),
  language: z.enum(['ja', 'en', 'ko']).optional(),
  filename: z.string().optional(),
  filePath: z.string().optional(),
  pdfBase64: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  runtimeId: z.string().trim().min(1).max(60).optional(),
  forceOverwrite: z.boolean().optional(),
  tocEntries: z.array(TocEntrySchema).min(1),
  lessonJobs: z.array(z.object({
    lessonId: z.string(),
    text: z.string(),
  })).optional(),
});

/** 同步和后台入口共享同一份请求校验。宿主依赖只能来自网关。 */
export async function parsePipelineInput(
  userId: string,
  raw: unknown,
  host: Pick<TextbookPipelineInput, 'mcpRegistry' | 'telemetryStore' | 'gatewayBaseUrl' | 'openChapterDriver' | 'poolDriver' | 'onChapterScope'>,
  repo?: ContentRepository,
): Promise<Result<TextbookPipelineInput, BusinessError>> {
  if (!userId) return err(new BusinessError('E_INVALID_INPUT', '缺少用户标识', 'VALIDATION'));
  const parsed = PipelineRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return err(new BusinessError('E_INVALID_INPUT', '请求体格式不正确，缺少 title 或 tocEntries', 'VALIDATION'));
  }
  const body = parsed.data;
  let pdf: Uint8Array | undefined;
  if (body.filePath) {
    const file = await readLocalPdfFile(body.filePath);
    if (!file.ok) return err(file.error);
    pdf = file.value.bytes;
  } else if (body.pdfBase64) {
    try {
      pdf = new Uint8Array(Buffer.from(body.pdfBase64, 'base64'));
    } catch {
      return err(new BusinessError('E_INVALID_INPUT', '提供的 pdfBase64 无法正常解码为二进制数据', 'VALIDATION'));
    }
  }
  if (!body.lessonJobs?.length && !pdf) {
    return err(new BusinessError(
      'E_INVALID_INPUT',
      '请提供章节文本切片 (lessonJobs) 或教材文件 (filePath / pdfBase64)',
      'VALIDATION',
    ));
  }
  if (body.smartToken) {
    if (!repo || !pdf || !body.filePath || body.documentId !== undefined || body.forceOverwrite || body.pdfBase64 || body.lessonJobs) {
      return err(new BusinessError('E_SMART_SOURCE', '智能导入仅适用于未导入的本地 PDF。', 'VALIDATION'));
    }
    const source = await checkNewSmartSource(repo, userId, pdf);
    if (!source.ok) return source;
    if (smartProof(userId, source.value, body.tocEntries) !== body.smartToken) {
      return err(new BusinessError('E_SMART_CHANGED', '文件或目录已变化，请重新识别。', 'VALIDATION'));
    }
  }
  return ok({
    userId,
    title: body.title.trim(),
    tocEntries: body.tocEntries,
    ...(body.traceId ? { traceId: body.traceId } : {}),
    ...(body.documentId ? { documentId: body.documentId } : {}),
    ...(body.language ? { language: body.language } : {}),
    ...(body.filename ? { filename: body.filename } : {}),
    ...(body.lessonJobs ? { lessonJobs: body.lessonJobs } : {}),
    ...(pdf ? { pdf } : {}),
    ...(body.forceOverwrite !== undefined ? { forceOverwrite: body.forceOverwrite } : {}),
    ...(body.model ? { model: body.model } : {}),
    ...(body.effort ? { effort: body.effort } : {}),
    ...(body.runtimeId ? { runtimeId: body.runtimeId } : {}),
    ...TextbookPipelineSettingsSchema.parse(body),
    ...host,
  });
}
