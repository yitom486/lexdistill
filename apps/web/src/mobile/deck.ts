import { z } from 'zod';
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
const scheduled = cardSchema.extend({
  revision: z.number().int().nonnegative(),
  dueAtMs: z.number().int().positive().max(8_640_000_000_000_000).nullable(),
}).refine(card => (card.revision === 0) === (card.dueAtMs === null));
const deckSchema = z.strictObject({ cards: scheduled.array() });
const delay = z.number().int().positive();
export const intervals = z.strictObject({ AGAIN: delay, HARD: delay, GOOD: delay, EASY: delay });
export type Card = z.infer<typeof cardSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type ScheduledCard = z.infer<typeof scheduled>;

function starters(cards: CardSeed[], language: 'ja' | 'en') {
  return cards.map(c => cardSchema.parse({
    id: c.id, front: c.front, back: c.back, language,
    reading: c.phonetic, example: c.exampleJp, translation: c.exampleZh,
  }));
}
export const starterCards = [...starters(INITIAL_CARD_SEEDS, 'ja'), ...starters(INITIAL_EN_CARD_SEEDS, 'en')];

export function loadDeck(raw: unknown): ScheduledCard[] {
  const { cards } = deckSchema.parse(raw);
  if (new Set(cards.map(item => item.id)).size !== cards.length) throw new Error('卡片编号重复');
  return cards;
}

export function receipt(raw: unknown, id: string, revision: number): ScheduledCard {
  const saved = scheduled.parse(raw);
  if (saved.id !== id || saved.revision !== revision) throw new Error('保存回执不匹配，请重新读取卡片。');
  return saved;
}

export function queueAt(cards: ScheduledCard[], now: number) {
  const due: ScheduledCard[] = [];
  const fresh: ScheduledCard[] = [];
  let next: number | null = null;
  for (const card of cards) {
    const at = card.dueAtMs;
    if (at === null) fresh.push(card);
    else if (at <= now) due.push(card);
    else if (next === null || at < next) next = at;
  }
  due.sort((a, b) => (a.dueAtMs ?? 0) - (b.dueAtMs ?? 0));
  return { due: due.concat(fresh), next };
}

export function rate(card: ScheduledCard, rating: CardReviewRating, at: number): Review {
  if ((card.dueAtMs ?? 0) > at) throw new Error('还未到复习时间，请检查系统时间。');
  return reviewSchema.parse({ cardId: card.id, revision: card.revision + 1, rating, at });
}
