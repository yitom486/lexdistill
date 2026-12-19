import { z } from 'zod';
import { FlashcardSchema, type CardReviewRating } from '@lexdistill/protocol';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { detectTauri } from './capabilities.js';
import { tauriInvoke } from './tauri-capabilities.js';

const count = z.number().int().nonnegative();
const pageSchema = z.object({
  total: count, dueCount: count, nextDueAtMs: z.number().int().nullable(),
  cards: z.array(FlashcardSchema),
});

export function usesLocalReview(userId: string) {
  return userId === DEFAULT_USER_ID && detectTauri();
}

async function invoke(cmd: string, args: Record<string, unknown>) {
  try {
    return await tauriInvoke(cmd, args);
  } catch (cause) {
    if (cause instanceof Error) throw cause;
    throw new Error(typeof cause === 'string' ? cause : '本地复习暂时不可用。');
  }
}

export async function localCards(language: TrackLanguage, dueOnly: boolean) {
  const request = { language, dueOnly, limit: dueOnly ? 1 : 500, offset: 0 };
  const result = pageSchema.safeParse(await invoke('local_review_page', { request }));
  if (!result.success || result.data.dueCount > result.data.total ||
    result.data.cards.length !== Math.min(request.limit, dueOnly ? result.data.dueCount : result.data.total) ||
    result.data.cards.some(card => card.userId !== DEFAULT_USER_ID || card.language !== language)) {
    throw new Error('本地卡片数据不匹配，请重新读取。');
  }
  return result.data;
}

export async function localGrade(id: string, rating: CardReviewRating, expectedDueAt: string, expectedReps: number) {
  const review = { userId: DEFAULT_USER_ID, cardId: id, rating, expectedDueAt, expectedReps };
  const result = FlashcardSchema.shape.fsrs.safeParse(await invoke('local_review_grade', { review }));
  if (!result.success || result.data.reps !== expectedReps + 1) throw new Error('评分回执不匹配，请重新读取。');
  return result.data;
}
