import { expect, test } from 'bun:test';
import { scheduleNextReview, initFsrsState } from '@lexdistill/learner-core';
import { loadDeck, queueAt, rate, starterCards } from './deck.js';

const now = Date.UTC(2026, 11, 18, 3);
const card = { id: 'one', front: '空', back: '天空' };
const fixture = { cards: [card], reviews: [] };

test('opening a phone deck preserves FSRS learning steps, due time and revision', () => {
  const first = queueAt(loadDeck(fixture), now).due[0]!;
  const event = rate(first, 'GOOD', now);
  const disk = JSON.stringify({ ...fixture, reviews: [event] });
  const reopened = loadDeck(JSON.parse(disk));
  const expected = scheduleNextReview(initFsrsState(new Date(now)), 'GOOD', new Date(now));
  expect(reopened[0]?.state).toEqual(expected);
  expect(queueAt(reopened, now).due).toHaveLength(0);
  const next = Date.parse(expected.dueAt);
  expect(queueAt(reopened, now).next).toBe(next);
  const again = queueAt(reopened, next).due[0]!;
  expect(rate(again, 'AGAIN', next).revision).toBe(2);
  expect(() => rate(again, 'GOOD', now)).toThrow();
});

test('rejects malformed, orphaned and out-of-order ratings instead of resetting the deck', () => {
  const event = { cardId: card.id, rating: 'HARD', at: now, revision: 1 };
  for (const change of [{ cardId: 'unknown' }, { revision: 2 }, { rating: 'typo' }, { at: -1 }]) {
    expect(() => loadDeck({ ...fixture, reviews: [{ ...event, ...change }] })).toThrow();
  }
  expect(() => loadDeck({ ...fixture, reviews: [event, event] })).toThrow();
});

test('Japanese and English starter cards are fresh, and due reviews precede new cards', () => {
  const deck = loadDeck({ cards: starterCards, reviews: [] });
  expect(deck.some(c => c.language === 'ja')).toBe(true);
  expect(deck.some(c => c.language === 'en')).toBe(true);
  expect(deck.every(c => c.revision === 0)).toBe(true);
  const event = rate(deck[1]!, 'AGAIN', now);
  const restored = loadDeck({ cards: starterCards, reviews: [event] });
  expect(queueAt(restored, now + 86400000).due[0]?.id).toBe(event.cardId);
});
