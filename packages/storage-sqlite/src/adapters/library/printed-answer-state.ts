import { PrintedKeySchema } from '@lexdistill/document-model';
import { BusinessError } from '@lexdistill/shared';

export function printedAnswerState(row: {
  type:string; source:string; printedKeyJson:string | null; answerJson:string | null;
}, fingerprint:string | null) {
  if (!fingerprint || row.type !== 'FILL_BLANK' || row.source !== 'TEXTBOOK') return {};
  if (!row.printedKeyJson) return { printedKey:null };
  const key = PrintedKeySchema.parse(JSON.parse(row.printedKeyJson));
  const original: unknown = JSON.parse(row.answerJson ?? 'null');
  if (key.fingerprint !== fingerprint || key.slots.length !== (Array.isArray(original) ? original.length : 1)) {
    throw new BusinessError('E_PRINTED_KEY_STALE','教材或空位数已变化，请重新核对答案。','VALIDATION');
  }
  return { printedKey:key };
}
