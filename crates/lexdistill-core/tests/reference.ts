// Test-only oracle. Production Rust never starts Bun or imports the TS scheduler.
import {
  fsrsScheduler, initFsrsState, type FsrsState, type scheduleNextReview,
} from '../../../packages/learning-algorithms/src/fsrs.ts';

type Grade = Parameters<typeof scheduleNextReview>[1];
const grades: Grade[] = ['AGAIN', 'HARD', 'GOOD', 'EASY'];
const start = Date.parse('2026-03-08T09:55:00.000Z');
const day = 86_400_000;
const initial = initFsrsState(new Date(start));
const rows: unknown[] = [];

function snapshot({ dueAt, lastReviewedAt, ...fields }: FsrsState) {
  return {
    ...fields,
    dueAtMs: Date.parse(dueAt),
    lastReviewedAtMs: lastReviewedAt === undefined ? null : Date.parse(lastReviewedAt),
  };
}

function step(state: FsrsState, parent: number | null, rating: Grade, nowMs: number,
              algorithmId = fsrsScheduler.algorithmId, version = fsrsScheduler.algorithmVersion) {
  const result = fsrsScheduler.schedule({
    state, rating, now: new Date(nowMs), algorithmId, algorithmVersion: version,
  });
  const index = rows.length;
  rows.push({
    algorithmId, version, parent, input: snapshot(state), rating, nowMs,
    expected: result.ok ? snapshot(result.value.trace.outputState) : result.error.code,
  });
  return { index, state: result.ok ? result.value.state : null };
}

function walk(state: FsrsState, parent: number | null, depth: number) {
  const delta = [0, 600_000, day, 7 * day, 30 * day][depth];
  if (delta === undefined) return;
  for (const grade of grades) {
    const next = step(state, parent, grade, start + delta);
    if (!next.state) throw new Error('Unexpected reference failure at ' + next.index);
    walk(next.state, next.index, depth + 1);
  }
}
walk(initial, null, 0);
if (rows.length !== 1364) throw new Error('Incomplete FSRS tree');

// Continue from each previous result. Exercise sub-day returns, late reviews,
// and many successive updates to the same memory state.
let current: FsrsState = initial;
let previous: number | null = null;
let now = start;
let seed = 42;
for (let i = 0; i < 512; i++) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  const grade = grades[seed >>> 30]!;
  now += [1, 61_000, 3_600_000, day, 2 * day, 7 * day, 38 * day, 365 * day][(seed >>> 20) % 8]!;
  const next = step(current, previous, grade, now);
  if (!next.state) throw new Error('Unexpected history failure at ' + next.index);
  previous = next.index;
  current = next.state;
}

const late = Date.parse('2024-02-29T23:59:59.999Z');
const mature: FsrsState = {
  state: 'REVIEW', difficulty: 7.5, stability: 21.56, reps: 16, lapses: 2,
  dueAt: new Date(late + day).toISOString(), lastReviewedAt: new Date(late).toISOString(),
};
for (const rating of grades) {
  for (const delay of [0, 1, day - 1, day, 1000 * day, 36500 * day]) {
    step(mature, null, rating, late + delay);
  }
  step({ ...mature, stability: 36500, difficulty: 1 }, null, rating, start);
  step({ ...mature, stability: 0.001, difficulty: 10 }, null, rating, start);
}
step(mature, null, 'GOOD', late - 1);
step({ ...mature, difficulty: 11 }, null, 'GOOD', start);
step({ ...mature, stability: 0 }, null, 'GOOD', start);
const { lastReviewedAt: _last, ...missing } = mature;
step(missing, null, 'GOOD', start);
step(initial, null, 'BAD' as Grade, start);
step(initial, null, 'GOOD', start, 'sm2');
step(initial, null, 'GOOD', start, 'fsrs', '1.0.0');

process.stdout.write(JSON.stringify(rows));
