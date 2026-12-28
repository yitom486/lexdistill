import { initFsrsState, scheduleNextReview, type FsrsState } from '@lexdistill/learning-algorithms';

export const minimumSpacing = 86_400_000;
const horizon = 7 * minimumSpacing;

export interface CoachEvidence {
  key: string;
  target: string;
  answeredAt: number;
  matched: number;
  choice: number;
  changed: number;
}

const priority = { contrast: 0, retry: 1, recall: 2, transfer: 3, maintenance: 4 };
type Strategy = keyof typeof priority;

type Outcome = 'unverified' | 'first_match' | 'repeated' | 'missed' | 'slipped' | 'stalled' | 'recovered';
export interface RecallEffect { state: Outcome; tested: number; matched: number }

// Only compare delayed, new-context cloze answers with a surviving baseline.
// A choice or immediate correction can change the lesson, never this measurement.
function evaluate(previous: Progress | undefined, row: CoachEvidence): RecallEffect {
  const last = previous?.effect ?? { state: 'unverified', tested: 0, matched: 0 };
  if (!previous || row.choice || !row.changed || row.answeredAt - previous.answeredAt < minimumSpacing) return last;
  const wasMatch = last.state === 'first_match' || last.state === 'repeated' || last.state === 'recovered';
  let state: Outcome;
  if (!last.tested) state = row.matched ? 'first_match' : 'missed';
  else if (row.matched) state = wasMatch ? 'repeated' : 'recovered';
  else state = wasMatch ? 'slipped' : 'stalled';
  return { state, tested: last.tested + 1, matched: last.matched + Number(row.matched) };
}

interface Progress {
  effect: RecallEffect;
  answeredAt: number;
  state: FsrsState;
  attempts: number;
  mismatches: number;
  consecutiveMisses: number;
  strategy: Strategy;
  due: number;
}

// FSRS grades here are scheduling signals derived only from dialogue evidence.
// No flashcard, learner rating or independent assessment is created.
function advance(previous: Progress | undefined, row: CoachEvidence): Progress {
  const attempts = (previous?.attempts ?? 0) + 1;
  const consecutiveMisses = row.matched ? 0 : (previous?.consecutiveMisses ?? 0) + 1;
  const effect = evaluate(previous, row);
  const recall = effect.matched > (previous?.effect.matched ?? 0);
  // A same-day repeat moves the 24-hour floor but cannot extend FSRS stability.
  const earliest = row.answeredAt + minimumSpacing;
  if (previous && row.matched && !row.changed) {
    // The correction still ends a run of misses and changes the next prompt.
    const strategy = row.choice ? 'recall' : previous.strategy === 'maintenance' ? 'maintenance' : 'transfer';
    return { ...previous, answeredAt: row.answeredAt, attempts, consecutiveMisses: 0, strategy, due: Math.max(previous.due, earliest) };
  }
  const now = new Date(row.answeredAt);
  const signal = !row.matched ? 'AGAIN' : row.choice ? 'HARD' : 'GOOD';
  const state = scheduleNextReview(previous?.state ?? initFsrsState(now), signal, now);
  // Recheck a recovery after one day before extending the interval. Recognition
  // between two failed recall checks must not erase the need for contrast.
  const extend = recall && effect.state !== 'recovered';
  const contrast = consecutiveMisses >= 2 || (!row.matched && effect.state === 'stalled');
  const strategy = contrast ? 'contrast' : consecutiveMisses ? 'retry'
    : row.choice ? 'recall' : extend ? 'maintenance' : 'transfer';
  return {
    state, attempts, consecutiveMisses, strategy, answeredAt: row.answeredAt, effect,
    mismatches: (previous?.mismatches ?? 0) + Number(!row.matched),
    due: extend ? Math.max(earliest, Date.parse(state.dueAt)) : earliest,
  };
}

function summarize(row: CoachEvidence, progress: Progress) {
  const { strategy, due, attempts, mismatches, effect } = progress;
  return {
    target: row.target, answeredAt: row.answeredAt, dueAt: new Date(due).toISOString(),
    format: strategy === 'contrast' || strategy === 'retry' ? 'choice' : 'cloze',
    strategy, attempts, mismatches, spacedRecalls: effect.matched, effect,
  };
}

export type Review = ReturnType<typeof summarize>;

// Stream rows in (target_key, id) order. Rebuild from surviving evidence so
// deleting a source removes its influence without a second mutable schedule.
export function* reviewTargets(rows: Iterable<CoachEvidence>) {
  let prior: CoachEvidence | undefined;
  let progress: Progress | undefined;
  for (const row of rows) {
    if (prior && progress && prior.key !== row.key) {
      yield summarize(prior, progress);
      progress = undefined;
    }
    progress = advance(progress, row);
    prior = row;
  }
  if (prior && progress) yield summarize(prior, progress);
}

export const reviewCalendar = () => new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });

export function reviewOutlook(rows: Iterable<CoachEvidence>, now: number) {
  const evaluation = { targets: 0, tested: 0, matched: 0, unverified: 0, first_match: 0, repeated: 0,
    missed: 0, slipped: 0, stalled: 0, recovered: 0 };
  const due: Review[] = [];
  const upcoming: Review[] = [];
  const counts = new Map<string, number>();
  const calendar = reviewCalendar();
  let dueCount = 0, upcomingCount = 0, laterCount = 0;
  let nextLaterAt: string | null = null;
  const byDate = (a: Review, b: Review) => a.dueAt.localeCompare(b.dueAt);
  // Give older weeks precedence so repeated misses cannot starve other targets.
  const weeksLate = (item: Review) => Math.floor((now - Date.parse(item.dueAt)) / horizon);
  for (const item of reviewTargets(rows)) {
    evaluation.targets++;
    evaluation[item.effect.state]++;
    evaluation.tested += item.effect.tested;
    evaluation.matched += item.effect.matched;
    const time = Date.parse(item.dueAt);
    if (time <= now) {
      dueCount++;
      due.push(item);
      due.sort((a, b) => weeksLate(b) - weeksLate(a) || priority[a.strategy] - priority[b.strategy] || byDate(a, b));
      if (due.length > 3) due.pop();
    } else if (time <= now + horizon) {
      upcomingCount++;
      const day = calendar.format(time);
      counts.set(day, (counts.get(day) ?? 0) + 1);
      upcoming.push(item);
      upcoming.sort(byDate);
      if (upcoming.length > 5) upcoming.pop();
    } else {
      laterCount++;
      if (!nextLaterAt || item.dueAt < nextLaterAt) nextLaterAt = item.dueAt;
    }
  }
  if (!dueCount && !upcomingCount && !laterCount) return null;
  const upcomingByDay = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count }));
  return { kind: 'assisted', asOf: new Date(now).toISOString(), through: new Date(now + horizon).toISOString(),
    timeZone: calendar.resolvedOptions().timeZone, upcomingByDay, evaluation,
    dueCount, due, upcomingCount, upcoming, laterCount, nextLaterAt };
}

export function practiceGuidance({ strategy, effect }: Review) {
  if (strategy === 'transfer' && effect.state === 'recovered') return '换句回忆恢复一次。先再换一个语境做无选项填空，暂不延长间隔。';
  if (strategy === 'contrast' && effect.state === 'stalled') return '连续两次延时换句填空未吻合。改用短句三选一，作答后对比易混表达，再换句撤去选项。';
  if (strategy === 'retry' && effect.state === 'slipped') return '本次换句回忆未复现。改用 choice 核对语境差别，答后再解释。';
  switch (strategy) {
    case 'contrast': return '连续未吻合。先用上下文清晰的短句做三选一，答后对比易混表达。';
    case 'retry': return '上次与原文不符。建议用 choice 做语境选择题，答后解释。';
    case 'recall': return '上次在选项中答中。改用 cloze 检验无选项回忆。';
    case 'transfer': return '填空与原文吻合。用 cloze 检验换句后能否回忆。';
    case 'maintenance': return '曾在换句填空中答中。用 cloze 在不同场景复查保持情况。';
  }
}
