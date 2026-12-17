import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { MaxExamPdfBytes, type PdfExamSource } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { ensurePdfRuntime } from '../../../infrastructure/pdf-runtime/pdf-runtime.js';
import { invalid } from '../assessment/item-versions.js';

export async function previewExam(source: PdfExamSource, signal: AbortSignal) {
  const bytes = Buffer.from(source.pdf, 'base64');
  if (bytes.length > MaxExamPdfBytes || bytes.toString('base64') !== source.pdf ||
      bytes.subarray(0,5).toString() !== '%PDF-') invalid('无效或过大的 PDF 试卷。');
  const document = await PDFDocument.load(bytes, { updateMetadata:false }).catch(() => invalid('请使用可读取、未加密的 PDF。'));
  if (document.getPageCount() < source.end) invalid('试卷共 ' + document.getPageCount() + ' 页，请核对页码。');
  const { inspector } = await ensurePdfRuntime({ needPdfium:true, signal });
  if (!inspector.renderPdfPages) invalid('请先更新本机 PDF 组件。');
  const pages = [];
  let total = 0;
  for (let page = source.start; page <= source.end; page++) {
    const { width, height } = document.getPage(page-1).getSize();
    if (!(width > 0 && height > 0 && width <= 1600 && height <= 1600)) invalid('试卷页面尺寸超出当前支持范围。');
    if (signal.aborted) throw new BusinessError('E_TEXT_CANCELLED', '试卷读取已停止。', 'AGENT_RUNTIME');
    const images = await inspector.renderPdfPages(bytes, [page], { dpi: 130 });
    const image = images[0];
    if (images.length !== 1 || image?.pageNumber !== page || !image.png.length) invalid('试卷图片或页码不完整。');
    total += image.png.byteLength;
    if (total > 10 * 1024 * 1024) invalid('选定页面的图片超过 10 MiB，请减少页数。');
    pages.push({ page, png: Buffer.from(image.png).toString('base64') });
  }
  return { totalPages: document.getPageCount(), packet: { label:source.label, rights:source.rights, digest:createHash('sha256').update(bytes).digest('hex'), pages } };
}
