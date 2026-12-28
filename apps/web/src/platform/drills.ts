import {
  parseDesktopDrill,
  parseDesktopKanaWords,
  parseDesktopHangulWords,
  type DesktopDrill,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID as userId } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export async function recordDrill(language: 'ja' | 'ko', input: DesktopDrill) {
  return parseDesktopDrill(
    await invokeLocal('local_record_drill', { answer: input }),
    userId,
    language,
    input
  );
}
export async function kanaWords(count: number, script?: 'HIRAGANA' | 'KATAKANA') {
  const request = { language: 'ja', count, ...(script && { script }) };
  return parseDesktopKanaWords(await invokeLocal('local_drill_words', { request }), userId, count);
}
export async function hangulWords(count: number) {
  const request = { language: 'ko', count };
  return parseDesktopHangulWords(await invokeLocal('local_drill_words', { request }), userId, count);
}
