import { z } from 'zod';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal as invoke } from './local-review.js';
import {
  desktopVocabularyReceipt, VocabularyCollectionSchema, VocabularyScopeSchema,
  type DailyPickRequest, type VocabularyScope,
} from '@lexdistill/protocol';

export function localDailyPick(request: DailyPickRequest): Promise<unknown> {
  return invoke('local_daily_pick', { request });
}

export function localVocabulary(language: TrackLanguage, scope: VocabularyScope): Promise<unknown> {
  return invoke('local_vocabulary', { language, scope });
}

export async function localCollectVocabulary(language: TrackLanguage, vocabularyId: string, scope: VocabularyScope) {
  const parsed = VocabularyScopeSchema.safeParse(scope);
  if (!parsed.success || !vocabularyId.trim()) throw new Error('请选择有效的词汇、教材和章节。');
  const result = desktopVocabularyReceipt(DEFAULT_USER_ID, vocabularyId, parsed.data, language).safeParse(await invoke('local_collect_vocabulary', {
    request: { language, vocabularyId, scope: parsed.data },
  }));
  if (result.success) return result.data;
  throw new Error('收藏回执与当前请求不符，请刷新词汇库确认。');
}

const collection = VocabularyCollectionSchema.extend({ entryId: z.string() });
export async function localCollectDictionaryEntry(language: TrackLanguage, entryId: string, requestId: string) {
  const result = collection.safeParse(await invoke('local_collect_dictionary_entry', {
    request: { language, entryId, requestId },
  }));
  if (result.success) {
    const { card, created } = result.data;
    // A previously collected synonym can keep the original source and an edited front.
    if (result.data.entryId === entryId && card.userId === DEFAULT_USER_ID && card.language === language &&
      card.type === 'VOCABULARY' && card.id.trim() && card.vocabularyId?.trim() && card.sourceEntryId?.trim() &&
      (!created || card.sourceEntryId === entryId) && Number.isFinite(Date.parse(card.fsrs.dueAt))) {
      return { card, created };
    }
  }
  throw new Error('收藏回执与当前请求不符，请核对后重试。');
}
