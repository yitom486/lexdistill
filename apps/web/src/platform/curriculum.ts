import {
  parseDesktopLessons,
  parseDesktopCompletion,
  parseDesktopKana,
  parseDesktopHangul,
  parseDesktopKanaQueue,
  type TargetLanguageCode,
  type DesktopKanaScope,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID as userId } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export const curriculumOptions = { networkMode: 'always', retry: false } as const;

export async function localLessons(language: TargetLanguageCode) {
  return parseDesktopLessons(await invokeLocal('local_lessons', { language }), userId, language);
}
export async function localCompleteLesson(language: TargetLanguageCode, skillId: string) {
  return parseDesktopCompletion(
    await invokeLocal('local_complete_lesson', { language, skillId }),
    userId,
    language,
    skillId
  );
}
export async function localKana(kind?: string) {
  return parseDesktopKana(await invokeLocal('local_curriculum_kana', { kind: kind || null }), kind);
}
export async function localHangul(kind?: string) {
  return parseDesktopHangul(await invokeLocal('local_curriculum_hangul', { kind: kind || null }), kind);
}
export async function localKanaQueue(request: DesktopKanaScope) {
  return parseDesktopKanaQueue(await invokeLocal('local_kana_queue', { request }), userId, request);
}
