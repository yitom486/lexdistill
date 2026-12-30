import { describe, it, expect } from 'bun:test';
import { COURSE_UNITS, unitsForTrack } from '../course-units.js';

describe('course-units（课程单元与解锁）', () => {
  it('ja 零基础 12 单元 + 初学 4 单元，前置成链', () => {
    const units = unitsForTrack('ja');
    expect(units.length).toBe(16);
    const ids = units.map((u) => u.id);
    expect(ids).toContain('ja-u-vowels');
    expect(ids).toContain('ja-u-exam0');
    // 前置引用的单元都存在（不断链）
    for (const u of units) {
      for (const r of u.requires) {
        expect(ids).toContain(r);
      }
    }
    // 无环：拓扑序存在（按 requires 逐个可满足）
    const done = new Set<string>();
    const pending = [...units];
    let progressed = true;
    while (pending.length > 0 && progressed) {
      progressed = false;
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i]!.requires.every((r) => done.has(r))) {
          done.add(pending[i]!.id);
          pending.splice(i, 1);
          progressed = true;
        }
      }
    }
    expect(pending.length).toBe(0);
  });

  it('en/ko 各有一条可走的线', () => {
    expect(unitsForTrack('en').length).toBeGreaterThan(0);
    expect(unitsForTrack('ko').length).toBeGreaterThan(0);
  });

  it('COURSE_UNITS 全量自检：阶段/活动合法', () => {
    const kinds = new Set(['NEW_WORDS', 'CARDS', 'GRAMMAR', 'READING', 'QUIZ', 'MISTAKES', 'PRACTICE_PLAN', 'ALPHABET']);
    for (const u of COURSE_UNITS) {
      expect([0, 1, 2, 3]).toContain(u.stage);
      expect(kinds.has(u.activity.planKind)).toBe(true);
      expect(u.title.length).toBeGreaterThan(0);
    }
  });
});
