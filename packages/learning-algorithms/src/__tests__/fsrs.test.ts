import { FSRSVersion } from 'ts-fsrs';
import { describe, expect, it } from 'bun:test';
import { isOk } from '@lexdistill/shared';
import {
  FSRS_ALGORITHM_ID,
  FSRS_ALGORITHM_VERSION,
  fsrsScheduler as scheduler,
  initFsrsState,
  scheduleNextReview,
  type FsrsState,
} from '../index.js';

const FIXED_NOW = new Date('2026-01-01T00:00:00Z');

function freshState(): FsrsState {
  return initFsrsState(FIXED_NOW);
}

describe('FSRS-6 reference vectors', () => {
  it('新卡还没有可估计的稳定性和难度', () => {
    expect(freshState()).toEqual({
      stability: 0,
      difficulty: 0,
      reps: 0,
      lapses: 0,
      state: 'NEW',
      dueAt: FIXED_NOW.toISOString(),
      learningSteps: 0,
      scheduledDays: 0,
    });
  });

  it('GOOD 进入第二学习步，再次答对进入长期复习', () => {
    const next = scheduleNextReview(freshState(), 'GOOD', FIXED_NOW);
    expect(next).toEqual({
      stability: 2.3065,
      difficulty: 2.11810397,
      reps: 1,
      lapses: 0,
      lastReviewedAt: FIXED_NOW.toISOString(),
      dueAt: '2026-01-01T00:10:00.000Z',
      state: 'LEARNING',
      learningSteps: 1,
      scheduledDays: 0,
    });
    const learned = scheduleNextReview(next, 'GOOD', new Date(next.dueAt));
    expect(learned.state).toBe('REVIEW');
    expect(learned.scheduledDays).toBeGreaterThan(0);
  });

  it('新卡 AGAIN 一分钟后再学，尚未发生长期遗忘', () => {
    expect(scheduleNextReview(freshState(), 'AGAIN', FIXED_NOW)).toEqual({
      stability: 0.212,
      difficulty: 6.4133,
      reps: 1,
      lapses: 0,
      lastReviewedAt: FIXED_NOW.toISOString(),
      dueAt: '2026-01-01T00:01:00.000Z',
      state: 'LEARNING',
      learningSteps: 0,
      scheduledDays: 0,
    });
  });

  it('同输入两次输出逐字节一致（确定性）', () => {
    const a = scheduleNextReview(freshState(), 'HARD', FIXED_NOW);
    const b = scheduleNextReview(freshState(), 'HARD', FIXED_NOW);
    expect(a).toEqual(b);
  });
});

describe('FSRS-6 scheduler entry', () => {
  it('版本戳 + trace 随行，状态与裸函数一致', () => {
    expect(scheduler.algorithmId).toBe(FSRS_ALGORITHM_ID);
    expect(scheduler.algorithmVersion).toBe(FSRS_ALGORITHM_VERSION);
    expect(FSRS_ALGORITHM_ID).toBe('fsrs');
    expect('v' + FSRS_ALGORITHM_VERSION).toBe(FSRSVersion);
    const input = freshState();
    const res = scheduler.schedule({
      algorithmId: 'fsrs',
      algorithmVersion: '6.0.1',
      state: input,
      rating: 'GOOD',
      now: FIXED_NOW,
    });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    const out = res.value;
    expect(out.algorithmId).toBe('fsrs');
    expect(out.algorithmVersion).toBe('6.0.1');
    expect(out.state).toEqual(scheduleNextReview(freshState(), 'GOOD', FIXED_NOW));
    expect(out.trace.algorithmId).toBe('fsrs');
    expect(out.trace.algorithmVersion).toBe('6.0.1');
    expect(out.trace.inputState).toEqual(input);
    expect(out.trace.outputState).toEqual(out.state);
    expect(out.trace.rating).toBe('GOOD');
    expect(out.trace.evaluatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('相同完整输入连跑两次：含 trace 在内的完整输出全等', () => {
    const first = scheduler.schedule({
      algorithmId: 'fsrs',
      algorithmVersion: '6.0.1',
      state: freshState(),
      rating: 'HARD',
      now: FIXED_NOW,
    });
    const second = scheduler.schedule({
      algorithmId: 'fsrs',
      algorithmVersion: '6.0.1',
      state: freshState(),
      rating: 'HARD',
      now: FIXED_NOW,
    });
    expect(isOk(first)).toBe(true);
    expect(isOk(second)).toBe(true);
    if (!isOk(first) || !isOk(second)) return;
    expect(second.value).toEqual(first.value);
  });

  it('错误算法 ID 或错误版本一律拒绝（不静默计算）', () => {
    const badId = scheduler.schedule({
      algorithmId: 'sm2',
      algorithmVersion: '6.0.1',
      state: freshState(),
      rating: 'GOOD',
      now: FIXED_NOW,
    });
    expect(isOk(badId)).toBe(false);
    if (isOk(badId)) return;
    expect(badId.error.code).toBe('E_ALGORITHM_VERSION');
    const badVersion = scheduler.schedule({
      algorithmId: 'fsrs',
      algorithmVersion: '1.0.0',
      state: freshState(),
      rating: 'GOOD',
      now: FIXED_NOW,
    });
    expect(isOk(badVersion)).toBe(false);
    if (isOk(badVersion)) return;
    expect(badVersion.error.code).toBe('E_ALGORITHM_VERSION');
  });
});
