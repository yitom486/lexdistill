import { PDFDocument } from 'pdf-lib';

export async function sampleExam(pages: string[]) {
  const pdf = await PDFDocument.create();
  for (const line of pages) pdf.addPage([420,500]).drawText(line, { x:30, y:350, size:14 });
  return pdf.save();
}
