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

interface Progress {
  state: FsrsState;
  attempts: number;
  mismatches: number;
  consecutiveMisses: number;
  spacedRecalls: number;
  strategy: Strategy;
  due: number;
}

// FSRS grades here are scheduling signals derived only from dialogue evidence.
// No flashcard, learner rating or independent assessment is created.
function advance(previous: Progress | undefined, row: CoachEvidence): Progress {
  const attempts = (previous?.attempts ?? 0) + 1;
  const consecutiveMisses = row.matched ? 0 : (previous?.consecutiveMisses ?? 0) + 1;
  const recall = !!row.matched && !!row.changed && !row.choice;
  // A same-day repeat moves the 24-hour floor but cannot extend FSRS stability.
  const earliest = row.answeredAt + minimumSpacing;
  if (previous && row.matched && !row.changed) {
    // The correction still ends a run of misses and changes the next prompt.
    const strategy = row.choice ? 'recall' : previous.strategy === 'maintenance' ? 'maintenance' : 'transfer';
    return { ...previous, attempts, consecutiveMisses: 0, strategy, due: Math.max(previous.due, earliest) };
  }
  const now = new Date(row.answeredAt);
  const signal = !row.matched ? 'AGAIN' : row.choice ? 'HARD' : 'GOOD';
  const state = scheduleNextReview(previous?.state ?? initFsrsState(now), signal, now);
  const strategy = consecutiveMisses >= 2 ? 'contrast' : consecutiveMisses ? 'retry'
    : row.choice ? 'recall' : recall ? 'maintenance' : 'transfer';
  return {
    state, attempts, consecutiveMisses, strategy,
    mismatches: (previous?.mismatches ?? 0) + Number(!row.matched),
    spacedRecalls: (previous?.spacedRecalls ?? 0) + Number(recall),
    due: recall ? Math.max(earliest, Date.parse(state.dueAt)) : earliest,
  };
}

function summarize(row: CoachEvidence, progress: Progress) {
  const { strategy, due, attempts, mismatches, spacedRecalls } = progress;
  return {
    target: row.target, answeredAt: row.answeredAt, dueAt: new Date(due).toISOString(),
    format: strategy === 'contrast' || strategy === 'retry' ? 'choice' : 'cloze',
    strategy, attempts, mismatches, spacedRecalls,
  };
}

type Review = ReturnType<typeof summarize>;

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

export function reviewOutlook(rows: Iterable<CoachEvidence>, now: number) {
  const due: Review[] = [];
  const upcoming: Review[] = [];
  const counts = new Map<string, number>();
  const calendar = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });
  let dueCount = 0, upcomingCount = 0, laterCount = 0;
  let nextLaterAt: string | null = null;
  const byDate = (a: Review, b: Review) => a.dueAt.localeCompare(b.dueAt);
  // Give older weeks precedence so repeated misses cannot starve other targets.
  const weeksLate = (item: Review) => Math.floor((now - Date.parse(item.dueAt)) / horizon);
  for (const item of reviewTargets(rows)) {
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
    timeZone: calendar.resolvedOptions().timeZone, upcomingByDay,
    dueCount, due, upcomingCount, upcoming, laterCount, nextLaterAt };
}

export function practiceGuidance(strategy: Strategy) {
  switch (strategy) {
    case 'contrast': return '连续未吻合。先用上下文清晰的短句做三选一，答后对比易混表达。';
    case 'retry': return '上次与原文不符。建议用 choice 做语境选择题，答后解释。';
    case 'recall': return '上次在选项中答中。改用 cloze 检验无选项回忆。';
    case 'transfer': return '填空与原文吻合。用 cloze 检验换句后能否回忆。';
    case 'maintenance': return '曾在换句填空中答中。用 cloze 在不同场景复查保持情况。';
  }
}
