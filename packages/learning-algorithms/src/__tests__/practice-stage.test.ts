import { expect, it } from 'bun:test';
import { PracticeEntrySchema } from '@lexdistill/protocol';
import { practiceFocus } from '../practice-stage.js';
import { groupPracticeV1 } from '../practice-observations-v1.js';

const start = Date.UTC(2026, 10, 1, 23, 55);
const day = 86_400_000;
function paper(no: number, delay: number, outcomes = [1,1,1], duration = 0) {
  const openedAt = new Date(start + delay).toISOString();
  const submittedAt = new Date(start + delay + duration).toISOString();
  return outcomes.map((correct, ordinal) => PracticeEntrySchema.parse({
    ref: String(100 * no + ordinal).padStart(64,'0'), source: 'assessment', skillId: 'en.reading.detail',
    task: { kind: 'file', type: 'choice', level: 'B1' }, newMaterial: true, seen: 'first-recorded',
    day: submittedAt.slice(0, 10), round: null, grading: 'key', assistance: 'declared-solo', correct, total: 1,
    target: { paperId: String(no), ordinal, openedAt, submittedAt,
      versionId: String(100 * no + ordinal).padStart(64, '0'), originId: String(no).padStart(64, '0') },
  }));
}

it('compares complete independent sets at the 24-hour opening boundary, independent of input order', () => {
  const first = paper(1, 0, [1,0,1], 100);
  const early = paper(2, day + 99, [1,1,1], day);
  expect(groupPracticeV1([...first,...early])[0]?.stage?.state).toBe('retest');
  const recent = paper(3, day + 100, [1,1,0,1,1]);
  const stage = groupPracticeV1([...first,...recent].reverse())[0]?.stage;
  expect(stage).toMatchObject({ state: 'reproduced', recent: { total: 5, correct: 4 },
    earlier: { total: 3, correct: 2 }, example: { paperId: '3', ordinal: 2 } });
  expect(groupPracticeV1([...first,...recent])[0]?.stage).toEqual(stage);
  expect(groupPracticeV1([...first,...paper(4, day * 2, [1,0,0])])[0]?.stage?.state).toBe('practice');
  expect(groupPracticeV1([...paper(5, 0, [0,0,1]),...recent])[0]?.stage?.state).toBe('retest');
});

it('keeps assisted answers, repeats and different levels or source kinds out of the stage', () => {
  const assisted = paper(1,0).map(e => ({ ...e, assistance: 'assisted' as const }));
  const repeat = paper(2,day).map(e => ({ ...e, newMaterial: false, seen: 'repeat' as const }));
  const eligible = paper(3, day * 2, [1,1]);
  const other = paper(4, day * 3).map(e => ({ ...e, task: { ...e.task!, level: 'B2' } }));
  const ai = paper(5, day * 4).map(e => ({ ...e, task: { ...e.task!, kind: 'ai' as const } }));
  expect(groupPracticeV1([...assisted,...repeat])[0]?.stage).toMatchObject({ state: 'unknown', example: null });
  const groups = groupPracticeV1([...assisted,...repeat,...eligible,...other,...ai]);
  expect(groups.map(g => g.stage?.state)).toEqual(['collect','retest','retest']);
  expect(groups[0]?.stage?.recent).toEqual({ correct: 2, total: 2 });
});

it('tracks each independent first miss once, separate from transfer to new material', () => {
  const first = paper(1, 0, [0, 0, 1], 200);
  const again = (no: number, when: number, correct: number, duration = 0) => {
    const repeat = paper(no, when, [correct], duration)[0]!;
    return PracticeEntrySchema.parse({ ...repeat, seen: 'repeat', newMaterial: false,
      target: { ...repeat.target, versionId: first[0]!.target!.versionId } });
  };
  const early = again(2, day + 199, 1, 2000);
  const assisted = { ...again(3, day * 3, 1), assistance: 'assisted' as const };
  const tooSoon = again(4, day * 3 + 1, 1);
  const unrelated = paper(5, day * 5, [1]).map(e => ({ ...e, seen: 'repeat' as const, newMaterial: false }));
  const past = [...first, early, assisted, tooSoon, ...unrelated];
  expect(groupPracticeV1(past)[0]?.followUp).toMatchObject({ missed: 2, tested: 0, corrected: 0 });
  const failed = again(6, day * 4 + 1, 0);
  const result = groupPracticeV1([failed,...past].reverse())[0]!;
  expect(result.followUp).toMatchObject({ missed: 2, tested: 1, corrected: 0, lastMissAt: failed.target!.submittedAt });
  const fixed = again(7, day * 5 + 1, 1);
  const after = groupPracticeV1([fixed,failed,...past])[0]!;
  expect(after.followUp).toMatchObject({ missed: 2, tested: 1, corrected: 1, lastMissAt: null,
    next: { paperId: '1', ordinal: 1, eligibleAt: new Date(start + day + 200).toISOString() } });
  expect(after.stage).toEqual(groupPracticeV1(first)[0]?.stage);
  expect(groupPracticeV1([fixed,failed,...past].reverse())[0]).toEqual(after);
});

it('does not infer retention from assisted first attempts, previous material or overlapping papers', () => {
  const a = paper(1,0,[0],day * 5)[0]!;
  const retry = (no: number, delay: number) => {
    const b = paper(no, delay,[1])[0]!;
    return PracticeEntrySchema.parse({ ...b, seen: 'repeat', newMaterial: false,
      target: { ...b.target, versionId: a.target!.versionId } });
  };
  const tries = [retry(2,day), retry(3,day * 3)];
  expect(groupPracticeV1([a,...tries])[0]?.followUp).toMatchObject({ missed: 1, tested: 0 });
  expect(groupPracticeV1([{...a,assistance:'assisted'},...tries])[0]?.followUp?.missed).toBe(0);
  expect(groupPracticeV1([{...a,newMaterial:false},...tries])[0]?.followUp?.missed).toBe(0);
});

it('checks transfer only on delayed solo new passages after a successful independent retry', () => {
  const base = paper(10,0,[0,1,1]);
  const retry = (n: number, delay: number, correct: number) => {
    const row = paper(n, delay, [correct], 200)[0]!;
    return PracticeEntrySchema.parse({ ...row, newMaterial: false, seen: 'repeat',
      target: { ...row.target, versionId: base[0]!.target!.versionId } });
  };
  const success = retry(11,day,1);
  const at = day * 2 + 200;
  const early = paper(12,at - 1,[1,1,1], day);
  const assisted = paper(13,at).map(e => ({ ...e, assistance: 'assisted' as const }));
  const familiar = paper(14,at).map(e => ({ ...e, newMaterial: false }));
  const harder = paper(15,at).map(e => ({ ...e, task: { ...e.task!, level: 'B2' } }));
  const other = paper(16,at).map(e => ({ ...e, task: { ...e.task!, kind: 'ai' as const } }));
  const history = [...base,success,...early,...assisted,...familiar,...harder,...other];
  const group = (entries: typeof history) => groupPracticeV1(entries).find(g => g.task?.kind === 'file' && g.task.level === 'B1')!;
  expect(group(history).transfer).toMatchObject({ state: 'collect', recent: { total: 0, correct: 0 },
    eligibleAt: new Date(start+at).toISOString(), anchor: { paperId: '11', ordinal: 0 } });
  const more = [...history,...paper(17,at,[0,1])];
  expect(group(more).transfer).toMatchObject({ state: 'collect', recent: { total: 2, correct: 1 } });
  const weak = [...more,...paper(18,at+1,[0,0])];
  expect(group(weak).transfer).toMatchObject({ state: 'practice', recent: { total: 4, correct: 1 },
    example: { paperId: '18', ordinal: 0 } });
  const strong = [...weak,...paper(19,at + day,[1,0,1])];
  const result = group(strong).transfer;
  expect(result).toMatchObject({ state: 'met', recent: { total: 3, correct: 2 } });
  expect(group([...strong,retry(20,day * 5,1)].reverse()).transfer).toEqual(result);
  expect(group([...strong,retry(21,day * 5,0)]).transfer).toBeUndefined();
  expect(group([...base,{...success,assistance:'assisted'}]).transfer).toBeUndefined();
  expect(group([...base,retry(22,day-1,1)]).transfer).toBeUndefined();
});

it('observes familiar successes even without initial mistakes, without elevating a self-rating', () => {
  const base = paper(23,0,[1]);
  const retry = paper(24,day,[1])[0]!;
  const again = PracticeEntrySchema.parse({ ...retry, newMaterial:false, seen:'repeat',
    target: { ...retry.target, versionId: base[0]!.target!.versionId } });
  const g = groupPracticeV1([...base,again,...paper(25,2*day,[0,0,1])])[0]!;
  expect(groupPracticeV1([...base,again])[0]?.followUp?.missed).toBe(0);
  expect(g.followUp?.missed).toBe(2);
  expect(g.transfer).toMatchObject({ state:'practice', recent:{ total:3, correct:1 } });
  expect(g.conditions?.soloNew.total).toBe(4);
});

it('separates delayed outcomes after initial success from recovery, ignoring early and assisted retries', () => {
  const first = paper(1, 0, [1,1,1,0]);
  const again = (n: number, delay: number, scores: number[]) => paper(n, delay, scores).map((e,i) =>
    PracticeEntrySchema.parse({ ...e, seen: 'repeat', newMaterial: false,
      target: { ...e.target, versionId: first[i]!.target!.versionId } }));
  const assisted = again(2, day, [1,1,0]).map(e => ({ ...e, assistance: 'assisted' as const }));
  const history = [...first, ...assisted, ...again(3, day * 2 - 1, [0,0,0,1])];
  expect(groupPracticeV1(history)[0]?.retention).toEqual({ total: 0, correct: 0 });
  const tested = [...history, ...again(4, day * 3, [0,1])];
  expect(groupPracticeV1(tested.reverse())[0]).toMatchObject({
    retention: { total: 2, correct: 1 }, followUp: { missed: 1, tested: 1, corrected: 1 },
  });
  expect(groupPracticeV1([...tested, ...again(5, day * 4, [1])])[0]?.retention).toEqual({ total: 2, correct: 2 });
});

it('chooses the observed teaching focus without extrapolating from a single delayed miss', () => {
  const focus = (first: number[], again: number[], fresh: number[]) => {
    const start = paper(31, 0, first);
    const repeats = paper(32, day, again).map((entry, i) => PracticeEntrySchema.parse({
      ...entry, seen: 'repeat', newMaterial: false,
      target: { ...entry.target, versionId: start[i]!.target!.versionId },
    }));
    return practiceFocus(groupPracticeV1([...start, ...repeats, ...paper(33, day * 2, fresh)])[0]!);
  };
  expect(focus([0,0,0], [1,1,1], [1,0,0])).toBe('transfer');
  expect(focus([1,1,1], [0,0,1], [1,1,1])).toBe('retained');
  expect(focus([0,0,0], [0,0,1], [1,1,1])).toBe('corrected');
  expect(focus([1,1,1], [0], [1,1,1])).toBe('recent');
  expect(focus([1,1,1], [0,1,1], [1,1,1])).toBe('recent');
});
