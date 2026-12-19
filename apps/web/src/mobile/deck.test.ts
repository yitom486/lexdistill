import { expect, test } from 'bun:test';
import { intervals, loadDeck, queueAt, rate, receipt, starterCards } from './deck.js';

const now = Date.UTC(2026, 11, 18, 3);
const card = { id: 'one', front: '空', back: '天空', revision: 0, dueAtMs: null };
const next = now + 600000;
const saved = { ...card, revision: 1, dueAtMs: next };

test('native due time and revision determine the next request', () => {
  expect(rate(card, 'GOOD', now)).toEqual({ cardId: 'one', revision: 1, rating: 'GOOD', at: now });
  const reopened = loadDeck({ cards: [receipt(saved, 'one', 1)] });
  expect(queueAt(reopened, now)).toEqual({ due: [], next });
  const again = queueAt(reopened, next).due[0]!;
  expect(rate(again, 'AGAIN', next).revision).toBe(2);
  expect(() => rate(again, 'GOOD', now)).toThrow();
});

test('invalid receipts cannot advance the local queue', () => {
  for (const change of [{ id: 'unknown' }, { revision: 2 }, { dueAtMs: null }, { dueAtMs: -1 }]) {
    expect(() => receipt({ ...saved, ...change }, 'one', 1)).toThrow();
  }
  expect(() => intervals.parse({ AGAIN: 60_000, HARD: 360_000, GOOD: 600_000 })).toThrow();
  expect(() => loadDeck({ cards: [card, card] })).toThrow();
  expect(() => loadDeck({ cards: [card], reviews: [] })).toThrow();
});

test('Japanese and English starter cards follow due reviews', () => {
  const fresh = starterCards.map(item => ({ ...item, revision: 0, dueAtMs: null }));
  const deck = loadDeck({ cards: [...fresh, saved] });
  expect(deck.some(c => c.language === 'ja')).toBe(true);
  expect(deck.some(c => c.language === 'en')).toBe(true);
  expect(queueAt(deck, next).due[0]?.id).toBe(saved.id);
});
