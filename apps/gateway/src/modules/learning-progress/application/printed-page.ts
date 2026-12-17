import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { BusinessError } from '@lexdistill/shared';
import { ensurePdfRuntime } from '../../../infrastructure/pdf-runtime/pdf-runtime.js';
import { readLocalPdfFile } from '../../library/public.js';

const invalid = (message:string):never => { throw new BusinessError('E_PRINTED_PAGE',message,'VALIDATION'); };

export async function previewPrintedPage(filePath:string, page:number, digest:string, signal:AbortSignal, includeNext = false) {
  const file = await readLocalPdfFile(filePath);
  if (!file.ok) throw file.error;
  const { bytes } = file.value;
  if (createHash('sha256').update(bytes).digest('hex') !== digest) return invalid('文件与导入时的 PDF 不一致，请选择原文件。');
  signal.throwIfAborted();
  const pdf = await PDFDocument.load(bytes,{ updateMetadata:false }).catch(() => invalid('无法打开教材，请检查文件是否加密。'));
  const pages = includeNext ? [page,page+1] : [page];
  if (pages.some(n => n > pdf.getPageCount())) return invalid('PDF 共 ' + pdf.getPageCount() + ' 页，请核对文件页码。');
  for (const n of pages) {
    const { width,height } = pdf.getPage(n-1).getSize();
    if (!(width > 0 && width <= 1600 && height > 0 && height <= 1600)) return invalid('页面尺寸超出支持范围。');
  }
  const { inspector } = await ensurePdfRuntime({ needPdfium:true, signal });
  if (!inspector.renderPdfPages) return invalid('请先更新本机 PDF 组件。');
  const images = await inspector.renderPdfPages(bytes,pages,{dpi:150});
  signal.throwIfAborted();
  if (images.length !== pages.length || images.some((image,i) => image.pageNumber !== pages[i] || !image.png.byteLength) ||
      images.reduce((total,image) => total + image.png.byteLength,0) > 10 * 1024 * 1024) {
    return invalid('答案页缺失、页码不符或合计超过 10 MiB。');
  }
  return { png:Buffer.from(images[0]!.png).toString('base64'),
    ...(images[1] ? {nextPng:Buffer.from(images[1].png).toString('base64')} : {}) };

}
