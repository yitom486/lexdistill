import { describe, expect, it } from 'bun:test';
import { updateKanaPracticeMemory } from '../index.js';

const NOW = new Date('2026-09-07T12:00:00.000Z');

describe('假名短期学习步骤', () => {
  it('答错：LEARNING/短重学 1 分钟/连错 1', () => {
    const memory = updateKanaPracticeMemory(undefined, false, NOW);
    expect(memory.fsrs.state).toBe('LEARNING');
    expect(memory.fsrs.reps).toBe(1);
    expect(memory.fsrs.lapses).toBe(0);
    expect(memory.fsrs.dueAt).toBe('2026-09-07T12:01:00.000Z');
    expect(memory.consecutiveErrors).toBe(1);
  });

  it('答对：LEARNING/十分钟后到期/清连错', () => {
    const memory = updateKanaPracticeMemory(undefined, true, NOW);
    expect(memory.fsrs.state).toBe('LEARNING');
    expect(memory.fsrs.reps).toBe(1);
    expect(memory.fsrs.dueAt).toBe('2026-09-07T12:10:00.000Z');
    expect(memory.consecutiveErrors).toBe(0);
  });
});
