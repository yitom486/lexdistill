import { readFile, stat } from 'node:fs/promises';
import type { AgentImageAttachment } from '@lexdistill/agent-runtime';
import { BusinessError } from '@lexdistill/shared';
import type { PdfTaskFile } from './pdf-task-workspace.js';

// Bound memory per active chapter. Never drop a page to fit.
const MAX_CHAPTER_PNG_BYTES = 32 * 1024 * 1024;

export async function readChapterImages(file: PdfTaskFile, signal: AbortSignal): Promise<AgentImageAttachment[]> {
  const result: AgentImageAttachment[] = [];
  let remaining = MAX_CHAPTER_PNG_BYTES;
  for (const image of file.images) {
    signal.throwIfAborted();
    const size = (await stat(image.path)).size;
    if (size > remaining) {
      throw new BusinessError('E_CHAPTER_IMAGE_BUDGET', '本章扫描图片超过 32 MiB，请拆分章节后再提取。', 'VALIDATION');
    }
    const png = await readFile(image.path, { signal });
    if (!size || png.byteLength !== size) {
      throw new BusinessError('E_CHAPTER_IMAGE_MISSING', '章节页面图缺失或已变化，请重新提取。', 'TOOL_EXECUTION');
    }
    remaining -= size;
    result.push({ png, label: '原PDF第' + image.originalPage + '页' });
  }
  return result;
}
