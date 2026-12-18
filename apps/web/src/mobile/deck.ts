import { z } from 'zod';
import { initFsrsState, scheduleNextReview, type FsrsState } from '@lexdistill/learner-core';
import { INITIAL_CARD_SEEDS, INITIAL_EN_CARD_SEEDS, type CardSeed } from '@lexdistill/flashcards/starter';
import { CardReviewRatingSchema, type CardReviewRating } from '@lexdistill/protocol';

const id = z.string().trim().min(1).max(96);
export const cardSchema = z.object({
  id,
  front: z.string().trim().min(1).max(120),
  back: z.string().trim().min(1).max(500),
  language: z.enum(['ja', 'en']).nullish(),
  reading: z.string().nullish(),
  example: z.string().nullish(),
  translation: z.string().nullish(),
});
const reviewSchema = z.object({
  cardId: id,
  revision: z.number().int().positive(),
  at: z.number().int().positive().max(8_640_000_000_000_000),
  rating: CardReviewRatingSchema,
});
const deckSchema = z.object({ cards: cardSchema.array(), reviews: reviewSchema.array() });
export type Card = z.infer<typeof cardSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type ScheduledCard = Card & { revision: number; state: FsrsState | null };

function starters(cards: CardSeed[], language: 'ja' | 'en') {
  return cards.map(c => cardSchema.parse({
    id: c.id, front: c.front, back: c.back, language,
    reading: c.phonetic, example: c.exampleJp, translation: c.exampleZh,
  }));
}
export const starterCards = [...starters(INITIAL_CARD_SEEDS, 'ja'), ...starters(INITIAL_EN_CARD_SEEDS, 'en')];

// The immutable local log is the source of truth. FSRS receives the original review times.
export function loadDeck(raw: unknown): ScheduledCard[] {
  const { cards, reviews } = deckSchema.parse(raw);
  const byId = new Map<string, ScheduledCard>();
  for (const card of cards) {
    if (byId.has(card.id)) throw new Error('卡片编号重复');
    byId.set(card.id, { ...card, revision: 0, state: null });
  }
  for (const event of reviews) {
    const current = byId.get(event.cardId);
    if (!current) throw new Error('复习记录缺少对应卡片');
    byId.set(event.cardId, applyReview(current, event));
  }
  return [...byId.values()];
}

export function applyReview(card: ScheduledCard, event: Review): ScheduledCard {
  if (card.id !== event.cardId || event.revision !== card.revision + 1) {
    throw new Error('复习记录不连续');
  }
  const time = new Date(event.at);
  const state = scheduleNextReview(card.state ?? initFsrsState(time), event.rating, time);
  return { ...card, state, revision: event.revision };
}

const dueTime = (card: ScheduledCard) => card.state ? Date.parse(card.state.dueAt) : null;
export function queueAt(cards: ScheduledCard[], now: number) {
  const due: ScheduledCard[] = [];
  const fresh: ScheduledCard[] = [];
  let next: number | null = null;
  for (const card of cards) {
    const at = dueTime(card);
    if (at === null) fresh.push(card);
    else if (at <= now) due.push(card);
    else if (next === null || at < next) next = at;
  }
  due.sort((a, b) => (dueTime(a) ?? 0) - (dueTime(b) ?? 0));
  return { due: due.concat(fresh), next };
}

export function rate(card: ScheduledCard, rating: CardReviewRating, at: number): Review {
  if ((dueTime(card) ?? 0) > at) throw new Error('还未到复习时间，请检查系统时间。');
  return reviewSchema.parse({ cardId: card.id, revision: card.revision + 1, rating, at });
}
