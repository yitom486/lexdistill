import {
  ReadingCheckSkill, type AnswerAssessment, type ReadingMeasure,
} from '@lexdistill/protocol';

export interface ReadingObservation {
  ref: string; paperId: string; ordinal: number; openedAt: string; submittedAt: string;
  materialKey: string; itemKey: string; seen: boolean; newMaterial: boolean;
  assistance: AnswerAssessment['assistance']; state: 'approved' | 'pending' | 'excluded';
  judgment: 'supported' | 'contradicted' | 'missing';
  confusion: 'missing-as-false' | 'false-as-missing' | null; correct: boolean;
}

const oneDay = 24 * 60 * 60 * 1000;
const empty = () => ({ correct: 0, total: 0 });
function record(bucket: ReturnType<typeof empty>, correct: boolean) {
  bucket.correct += Number(correct);
  bucket.total++;
}

// Integer Beta(a,b) CDF = P(Binomial(a+b-1,x) >= a). Only for the small, fixed reading pilot.
function quantile(a: number, b: number, target: number) {
  const n = a + b - 1;
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 48; step++) {
    const x = (lo + hi) / 2;
    let cdf = 0;
    let combinations = 1;
    for (let k = 0; k <= n; k++) {
      if (k >= a) cdf += combinations * x ** k * (1 - x) ** (n - k);
      combinations *= (n - k) / (k + 1);
    }
    if (cdf < target) lo = x;
    else hi = x;
  }
  return (lo + hi) / 2;
}

function estimate({ correct, total }: ReturnType<typeof empty>): ReadingMeasure['estimate'] {
  if (total < 3 || total > 100) return null;
  const a = correct + 1;
  const b = total - correct + 1;
  return { mean: a / (a + b), low: quantile(a, b, 0.05), high: quantile(a, b, 0.95), mass: 0.9 };
}

/** A skill-specific observation, never an exam score. A paper has a single exposure time. */
export function readingObservationsV1(observations: readonly ReadingObservation[]): ReadingMeasure {
  const ordered = [...observations].sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt)
    || (a.paperId === b.paperId ? a.ordinal - b.ordinal : a.paperId < b.paperId ? -1 : 1));
  const groups = { first: empty(), repeat: empty(), assisted: empty(), unknown: empty(), familiar: empty() };
  const delayedNew = empty();
  const delayedSame = empty();
  const materials = new Set<string>();
  const items = new Map<string, number>();
  const days = new Set<string>();
  const refs: ReadingMeasure['refs'] = [];
  const ids = new Set<string>();
  const byJudgment = { supported: empty(), contradicted: empty(), missing: empty() };
  let missingAsFalse = 0;
  let falseAsMissing = 0;
  let excluded = 0;
  let latest: number | null = null;
  let prior: number | null = null;
  let paperId = '';
  for (const e of ordered) {
    const opened = Date.parse(e.openedAt);
    const submitted = Date.parse(e.submittedAt);
    if (ids.has(e.ref) || !Number.isFinite(opened) || !Number.isFinite(submitted) || opened > submitted) {
      throw new Error('无法核对阅读证据的身份或时间');
    }
    ids.add(e.ref);
    if (e.state !== 'approved') {
      excluded++;
      continue;
    }
    if (paperId !== e.paperId) {
      prior = latest;
      paperId = e.paperId;
    }
    const day = e.submittedAt.slice(0, 10);
    const lastItem = items.get(e.itemKey);
    const group = e.assistance !== 'declared-solo' ? e.assistance
      : e.seen || lastItem !== undefined ? 'repeat'
      : e.newMaterial && !materials.has(e.materialKey) ? 'first' : 'familiar';
    record(groups[group], e.correct);
    const delayed = group === 'first' ? prior !== null && opened - prior >= oneDay
      : group === 'repeat' && lastItem !== undefined && opened - lastItem >= oneDay;
    if (delayed) record(group === 'first' ? delayedNew : delayedSame, e.correct);
    if (e.confusion && (e.correct || e.judgment !== (e.confusion === 'missing-as-false' ? 'missing' : 'contradicted'))) {
      throw new Error('混淆方向与原文判断不一致');
    }
    if (group === 'first') {
      record(byJudgment[e.judgment], e.correct);
      if (e.confusion === 'missing-as-false') missingAsFalse++;
      if (e.confusion === 'false-as-missing') falseAsMissing++;
    }
    materials.add(e.materialKey);
    items.set(e.itemKey, submitted);
    days.add(day);
    latest = Math.max(latest ?? submitted, submitted);
    refs.push({ ref: e.ref, paperId, ordinal: e.ordinal, day, group, delayed, correct: e.correct });
  }
  return {
    algorithmId: 'reading-evidence', algorithmVersion: '1.1.0', skillId: ReadingCheckSkill, ...groups,
    delayedNew, delayedSame, excluded, materials: materials.size, days: days.size,
    breakdown: { ...byJudgment, missingAsFalse: byJudgment.missing.total ? missingAsFalse : null,
      falseAsMissing: byJudgment.contradicted.total ? falseAsMissing : null },
    estimate: estimate(groups.first), latestDay: latest === null ? null : new Date(latest).toISOString().slice(0, 10),
    nextCheckAt: latest === null ? null : new Date(latest + oneDay).toISOString(), refs: refs.reverse(),
  };
}

export function assessReadingV1(observations: readonly ReadingObservation[]): ReadingMeasure {
  const result = readingObservationsV1(observations);
  return { ...result, refs: result.refs.slice(0, 18) };
}

/** Timing is anchored to generation, not proof that advice was read or caused a change.
 * The first 24 hours after the advice and papers already open at the cutoff are excluded. */
export function readingAroundAdviceV1(observations: readonly ReadingObservation[], generatedAt: string) {
  const anchor = Date.parse(generatedAt);
  if (!Number.isFinite(anchor)) throw new Error('无法核对建议生成时间');
  const before = { first: empty(), repeat: empty() };
  const after = { first: empty(), repeat: empty() };
  const byRef = new Map(observations.map(e => [e.ref, e]));
  for (const { ref, group, correct } of readingObservationsV1(observations).refs) {
    if (group !== 'first' && group !== 'repeat') continue;
    const e = byRef.get(ref)!;
    if (Date.parse(e.submittedAt) <= anchor) record(before[group], correct);
    else if (Date.parse(e.openedAt) - anchor >= oneDay) record(after[group], correct);
  }
  return { generatedAt, eligibleAt: new Date(anchor + oneDay).toISOString(), before, after };
}
