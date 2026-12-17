import { expect, it } from 'bun:test';
import { reviewPacket, scorePacket, syntheticReport } from './evaluation/review.js';

it('exports a stable blind panel without keys, explanations, references or model outputs', () => {
  const packet = reviewPacket();
  expect(packet).toEqual(reviewPacket());
  expect(packet.items).toHaveLength(33);
  expect(new Set(packet.items.map(item => item.id)).size).toBe(33);
  for (const item of packet.items) {
    expect(item.id).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(item).sort()).toEqual(['coaching','id','judgment','language','level','options','passage','prompt','skillId']);
  }
  expect(scorePacket(packet)).toMatchObject({ reviewed: 0, pending: 33,
    reference: { compared: 0, exactRate: null }, native: { compared: 0, exactRate: null } });
});

it('scores partial annotations only against reviewed items, independently of row order', () => {
  const packet = reviewPacket();
  const items = packet.items.reverse().map(item => {
    if (item.prompt === 'Where do both tours end?') return { ...item,
      judgment: { answer: 'A', difficulty: 'easier', guidanceFit: null, note: 'private-text' } };
    if (item.language === 'ja' && item.coaching) return { ...item,
      judgment: { answer: 'unsupported', difficulty: 'unsure', guidanceFit: 'no' } };
    return item;
  });
  const score = scorePacket({ ...packet, items });
  expect(score).toMatchObject({ reviewed: 2, pending: 31, difficulty: { easier: 1, unsure: 1 },
    guidanceFit: { no: 1 }, reference: { compared: 2, exact: 1 }, native: { compared: 2 },
    languages: { en: { reviewed: 1 }, ja: { reviewed: 1 }, ko: { reviewed: 0 } } });
  expect(JSON.stringify(score)).not.toContain('private-text');
});

it('rejects missing, duplicated, modified or stale items and impossible annotations', () => {
  const packet = reviewPacket();
  const [first, ...rest] = packet.items;
  const bad = (change: unknown) => () => scorePacket(change);
  expect(bad({ ...packet, version: 'old' })).toThrow();
  expect(bad({ ...packet, items: rest })).toThrow();
  expect(bad({ ...packet, items: [rest[0], ...rest] })).toThrow();
  for (const change of [{ prompt: 'changed' }, { id: '0'.repeat(64) }, { answer: 'A' },
    { judgment: { answer: 'H', difficulty: 'matched', guidanceFit: null } },
    { judgment: { answer: 'A', difficulty: 'unknown', guidanceFit: null } },
    { judgment: { answer: 'B', difficulty: 'unsure', guidanceFit: first!.coaching ? null : 'yes' } },
  ]) expect(bad({ ...packet, items: [{ ...first, ...change }, ...rest] })).toThrow();
});

it('separates deterministic categories from frozen independent native observations', () => {
  const report = syntheticReport();
  expect(report.perLanguage.map(row => row.language)).toEqual(['en','ja','ko']);
  for (const { localCategoryOnly, native } of report.perLanguage) {
    expect(localCategoryOnly).toMatchObject({ compared: 11, invalid: 3, falseBlocks: 0, missedBlocks: 0 });
    expect(native).toMatchObject({ compared: 4, invalid: 3, exact: 4, falseBlocks: 0, missedBlocks: 0 });
  }
});
