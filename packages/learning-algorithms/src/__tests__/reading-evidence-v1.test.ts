import { compareReadingModelsV1 } from '../reading-comparison-v1.js';
import { expect, it } from 'bun:test';
import { assessReadingV1, type ReadingObservation } from '../reading-evidence-v1.js';

function row(n: number, changes: Partial<ReadingObservation> = {}): ReadingObservation {
  const start = '2026-12-01T10:00:00.000Z';
  return {
    ref: String(n).padStart(64, '0'), paperId: 'p1', ordinal: n, openedAt: start, submittedAt: start,
    materialKey: String(n), itemKey: String(n), assistance: 'declared-solo', state: 'approved',
    seen: false, newMaterial: true, correct: n < 3, judgment: n < 3 ? 'supported' : 'missing', confusion: null, ...changes,
  };
}

it('separates 3/5 first attempts from a perfect assisted repeat without inferring mastery', () => {
  const first = Array.from({ length: 5 }, (_, i) => row(i, { confusion: i > 2 ? 'missing-as-false' : null }));
  const repeat = first.map((v, i) => row(i + 5, { paperId: 'p2', itemKey: v.itemKey, materialKey: v.materialKey,
    assistance: 'assisted', seen: true, newMaterial: false, correct: true }));
  const actual = assessReadingV1([...first, ...repeat]);
  expect(actual.first).toEqual({ correct: 3, total: 5 });
  expect(actual.assisted).toEqual({ correct: 5, total: 5 });
  expect(actual.materials).toBe(5);
  expect(actual.breakdown.missingAsFalse).toBe(2);
  expect(actual.delayedNew.total).toBe(0);
  expect(actual.estimate?.mean).toBeCloseTo(4 / 7);
  expect(actual.estimate?.low).toBeCloseTo(0.271338, 5);
  expect(actual.estimate?.high).toBeCloseTo(0.846839, 5);
  expect(actual).toEqual(assessReadingV1([...first, ...repeat].reverse()));
});

it('counts elapsed time at opening, one new sample per material and no future feedback', () => {
  const later = '2026-12-02T10:00:00.000Z';
  const delayed = { paperId: 'p2', openedAt: later, submittedAt: later };
  const records = [row(0), row(1, delayed), row(2, { ...delayed, materialKey: '1' }),
    row(3, { ...delayed, materialKey: '0', itemKey: '0', seen: true, newMaterial: false }),
    row(4, { ...delayed, assistance: 'unknown' }), row(5, { ...delayed, state: 'excluded' })];
  const result = assessReadingV1(records);
  expect(result.first.total).toBe(2);
  expect(result.familiar.total).toBe(1);
  expect(result.delayedNew).toEqual({ correct: 1, total: 1 });
  expect(result.delayedSame).toEqual({ correct: 0, total: 1 });
  expect(result.repeat.total).toBe(1);
  expect(result.days).toBe(2);
  expect(result.unknown.total).toBe(1);
  expect(result.excluded).toBe(1);
  expect(result.estimate).toBeNull();
  expect(result.nextCheckAt).toBe('2026-12-03T10:00:00.000Z');
  const early = row(2, { ...delayed, openedAt: '2026-12-02T09:59:59.999Z' });
  expect(assessReadingV1([row(0), early]).delayedNew.total).toBe(0);
  expect(assessReadingV1([row(0, { assistance: 'assisted' }), row(2, delayed)]).delayedNew.total).toBe(1);
});

it('does not turn a duplicate, excluded or unobserved event into evidence', () => {
  expect(assessReadingV1([])).toMatchObject({ days: 0, latestDay: null, nextCheckAt: null, estimate: null, refs: [] });
  expect(() => assessReadingV1([row(1), row(1)])).toThrow();
  expect(assessReadingV1([row(1, { state: 'excluded' })])).toMatchObject({ days: 0, excluded: 1, refs: [] });
});

it('keeps no exposure distinct from zero mix-ups and never counts a helped or repeated response twice', () => {
  const basic = [row(0), row(1, { judgment: 'contradicted', correct: false, confusion: 'false-as-missing' }),
    row(2, { judgment: 'missing', assistance: 'assisted' }), row(3, { state: 'excluded' }),
    row(4, { seen: true, newMaterial: false })];
  const partial = assessReadingV1(basic);
  expect(partial.breakdown).toEqual({
    supported: { correct: 1, total: 1 }, contradicted: { correct: 0, total: 1 }, missing: { correct: 0, total: 0 },
    missingAsFalse: null, falseAsMissing: 1,
  });
  const more = assessReadingV1([...basic, row(5, { judgment: 'missing', correct: true })]);
  expect(more.breakdown.missingAsFalse).toBe(0);
  expect(more.breakdown.missing).toEqual({ correct: 1, total: 1 });
  expect(more.algorithmVersion).toBe('1.1.0');
  expect(() => assessReadingV1([row(7, { judgment: 'supported', confusion: 'missing-as-false' })])).toThrow();
});

it('compares frequency, smoothing and an experimental sequence model on identical future papers', () => {
  const next = { paperId: 'next', openedAt: '2026-12-03T00:00:00.000Z', submittedAt: '2026-12-03T01:00:00.000Z' };
  const input = [row(0), row(1), row(2, { assistance: 'assisted' }), row(3, next), row(4, { ...next, correct: true }),
    row(5, { ...next, materialKey: '0' }), row(6, { ...next, assistance: 'unknown' })];
  const result = compareReadingModelsV1(input);
  expect(result.eligible).toBe(4);
  expect(result.tested).toBe(2);
  expect(result.folds).toHaveLength(1);
  expect(result.folds[0]?.train).toEqual([input[0]!.ref, input[1]!.ref]);
  expect(result.folds[0]?.test).toEqual([input[3]!.ref, input[4]!.ref]);
  expect(result.models.map(m => m.n)).toEqual([2, 2, 2]);
  expect(result.models[0]?.brier).toBe(0.5);
  expect(result.models[1]?.brier).toBe(0.3125);
  expect(result.models[2]?.brier).toBeGreaterThan(0);
  expect(compareReadingModelsV1([...input].reverse())).toEqual(result);
  const flipped = input.map(e => e.paperId === 'next' ? { ...e, correct: !e.correct } : e);
  expect(compareReadingModelsV1(flipped).folds[0]?.predictions).toEqual(result.folds[0]?.predictions);
  const cold = compareReadingModelsV1(input.slice(0, 2));
  expect(cold.models.every(s => s.brier === null && s.calibrationBias === null)).toBe(true);
});
