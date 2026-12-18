import { describe, expect, it } from 'bun:test';
import { scheduleFsrsReview, scheduleNextReview, type FsrsState } from '../index.js';

const now = new Date('2026-12-18T12:00:00Z');
const day = 86_400_000;
function reviewed(days: number, difficulty: number): FsrsState {
  return {
    stability: 10,
    difficulty,
    reps: 6,
    lapses: 0,
    state: 'REVIEW',
    lastReviewedAt: new Date(now.getTime() - days * day).toISOString(),
    dueAt: new Date(now.getTime() + (10 - days) * day).toISOString(),
  };
}

describe('记忆调度', () => {
  it('延迟后依然答对，比提前答对增长更多稳定性', () => {
    const late = scheduleNextReview(reviewed(30, 5), 'GOOD', now);
    const early = scheduleNextReview(reviewed(1, 5), 'GOOD', now);
    expect(late.stability).toBeGreaterThan(early.stability);
    expect(Date.parse(late.dueAt)).toBeGreaterThan(Date.parse(early.dueAt));
  });
  it('复习难度影响答对后的间隔', () => {
    const hard = scheduleNextReview(reviewed(30, 9), 'GOOD', now);
    const normal = scheduleNextReview(reviewed(30, 5), 'GOOD', now);
    expect(Date.parse(hard.dueAt)).toBeLessThan(Date.parse(normal.dueAt));
  });
  it('遗忘后在当日重学，记录一次遗忘', () => {
    const next = scheduleNextReview(reviewed(30, 5), 'AGAIN', now);
    expect(next.state).toBe('RELEARNING');
    expect(next.lapses).toBe(1);
    expect(Date.parse(next.dueAt) - now.getTime()).toBeLessThan(day);
  });
  it('拒绝缺失或晚于当前时间的复习记录', () => {
    for (const lastReviewedAt of [undefined, '2026-12-19T00:00:00Z', 'invalid']) {
      const state = { ...reviewed(1, 5), lastReviewedAt };
      const result = scheduleFsrsReview({ state, rating: 'GOOD', now });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('E_INVALID_INPUT');
    }
  });
});
