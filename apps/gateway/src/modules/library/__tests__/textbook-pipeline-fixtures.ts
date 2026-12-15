import type { TextbookContentKind } from '@lexdistill/document-model';
import type { BusinessError, Result } from '@lexdistill/shared';
import { PDFDocument } from 'pdf-lib';

export async function fixturePdf(pageCount: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pageCount; index++) pdf.addPage();
  return pdf.save();
}

export const requiredContent = {
  grammar: { items: [{ title: '方向表达', explanation: 'へ表示方向。', examples: [{ text: '学校へ行く。' }] }] },
  vocabulary: { items: [{ word: '学校', reading: 'がっこう', meaning: '学校', level: 'N5' }] },
  exercises: { items: [{ type: 'CHOICE', prompt: '方向助词？', options: ['へ', 'を'], answer: 'へ', difficultyTier: 1, difficultyReason: '单一助词识别' }] },
};
export async function submitRequired(submit: (raw: unknown, kind: TextbookContentKind) => Promise<Result<unknown, BusinessError>>, already: readonly TextbookContentKind[] = []) {
  for (const kind of Object.keys(requiredContent) as Array<keyof typeof requiredContent>) {
    if (already.includes(kind)) continue;
    const result = await submit(requiredContent[kind], kind); if (!result.ok) throw result.error;
  }
}
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
