import { describe, expect, it } from 'bun:test';
import { isOk } from '@lexdistill/shared';
import { updateKanaPracticeMemory } from '@lexdistill/learner-core';
import { scheduleFsrsReview } from '../index.js';

const NOW = new Date('2026-09-07T12:00:00.000Z');

const INIT = {
  stability: 1.0,
  difficulty: 5.0,
  reps: 0,
  lapses: 0,
  dueAt: '2026-09-07T12:00:00.000Z',
  state: 'NEW' as const,
};

describe('M6-1 scheduleFsrsReview', () => {
  it('输出含版本戳与自洽 trace', () => {
    const res = scheduleFsrsReview({ state: INIT, rating: 'GOOD', now: NOW });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.algorithmId).toBe('fsrs');
    expect(res.value.algorithmVersion).toBe('6.0.1');
    expect(res.value.trace.algorithmId).toBe('fsrs');
    expect(res.value.trace.algorithmVersion).toBe('6.0.1');
    expect(res.value.trace.evaluatedAt).toBe('2026-09-07T12:00:00.000Z');
    expect(res.value.trace.rating).toBe('GOOD');
    expect(res.value.trace.inputState).toEqual(INIT);
    expect(res.value.trace.outputState).toEqual(res.value.state);
  });

  it('同输入连跑两次输出全等（含 trace）', () => {
    const first = scheduleFsrsReview({ state: INIT, rating: 'AGAIN', now: NOW });
    const second = scheduleFsrsReview({ state: INIT, rating: 'AGAIN', now: NOW });
    expect(isOk(first)).toBe(true);
    expect(isOk(second)).toBe(true);
    if (!isOk(first) || !isOk(second)) return;
    expect(second.value).toEqual(first.value);
  });
});

describe('假名与闪卡排程一致', () => {
  it('答对路径：kana 透传的 fsrs 与正典入口输出全等', () => {
    const memory = updateKanaPracticeMemory({ fsrs: INIT, consecutiveErrors: 0 }, true, NOW);
    const direct = scheduleFsrsReview({ state: INIT, rating: 'GOOD', now: NOW });
    expect(isOk(direct)).toBe(true);
    if (!isOk(direct)) return;
    expect(memory.fsrs).toEqual(direct.value.state);
    expect(memory.consecutiveErrors).toBe(0);
  });

  it('答错路径：短重学覆盖 1 分钟且首轮为 LEARNING', () => {
    const memory = updateKanaPracticeMemory({ fsrs: INIT, consecutiveErrors: 0 }, false, NOW);
    expect(memory.fsrs.state).toBe('LEARNING');
    expect(memory.fsrs.dueAt).toBe(new Date(NOW.getTime() + 60 * 1000).toISOString());
    expect(memory.consecutiveErrors).toBe(1);
  });
});
