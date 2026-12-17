import { PracticeSetSize, type PracticeGroup, type PracticeEntry, type PracticeStage, type PracticeTransfer } from '@lexdistill/protocol';

const minimum = PracticeSetSize;
const spacing = 24 * 60 * 60 * 1000;
type Sample = { paperId: string; ordinal: number; openedAt: number; submittedAt: number; correct: boolean };

// Include every answer at the cutoff time so that a paper cannot be split by row order.
function latest(rows: Sample[]) {
  const cutoff = rows[minimum - 1]?.submittedAt ?? -Infinity;
  return rows.filter(row => row.submittedAt >= cutoff);
}

function score(rows: Sample[]) {
  return { total: rows.length, correct: rows.filter(row => row.correct).length };
}

const meetsThreshold = (s: ReturnType<typeof score>) => s.total >= minimum && s.correct * 3 >= s.total * 2;

export function hasRecentRetryMiss({ followUp, stage }: Pick<PracticeGroup, 'followUp' | 'stage'>) {
  return !!(followUp?.lastMissAt && stage?.latestAt && followUp.lastMissAt >= stage.latestAt);
}

/** Prioritize a still-unresolved retry pattern when it is at least as recent as the new set. */
export function practiceFocus(group: PracticeGroup) {
  const { retention, followUp } = group;
  const weakRetries = followUp && followUp.tested >= minimum &&
    !meetsThreshold({ total: followUp.tested, correct: followUp.corrected });
  if (weakRetries && hasRecentRetryMiss(group)) return 'corrected';
  if (group.transfer?.state === 'practice') return 'transfer';
  if (group.stage?.state === 'practice') return 'recent';
  if (retention && retention.total >= minimum && !meetsThreshold(retention)) return 'retained';
  if (weakRetries) return 'corrected';
  return 'recent';
}

function samples(entries: readonly PracticeEntry[]): Sample[] {
  return entries.map(({ target, correct }) => {
    if (!target || correct === null) throw new Error('缺少题库作答时间或判分');
    return { ...target, openedAt: Date.parse(target.openedAt), submittedAt: Date.parse(target.submittedAt), correct: correct === 1 };
  }).sort((a,b) => b.submittedAt - a.submittedAt || a.paperId.localeCompare(b.paperId) || a.ordinal - b.ordinal);
}

function exampleOf(rows: Sample[]) {
  const example = rows.find(row => !row.correct) ?? rows[0];
  return example ? { paperId: example.paperId, ordinal: example.ordinal } : null;
}

/** Inputs are independent first attempts on materials not opened before. */
export function practiceTransfer(entries: readonly PracticeEntry[], target: NonNullable<PracticeEntry['target']>): PracticeTransfer {
  const { paperId, ordinal, submittedAt } = target;
  const eligible = Date.parse(submittedAt) + spacing;
  const current = latest(samples(entries.filter(e => !e.target?.archived)).filter(row => row.openedAt >= eligible));
  const recent = score(current);
  return { anchor: { paperId, ordinal, submittedAt }, eligibleAt: new Date(eligible).toISOString(),
    state: recent.total < minimum ? 'collect' : meetsThreshold(recent) ? 'met' : 'practice',
    recent, example: exampleOf(current) };
}

export function practiceStage(entries: readonly PracticeEntry[]): PracticeStage {
  const rows = samples(entries);
  const current = latest(rows);
  const recent = score(current);
  const start = current.reduce((time, row) => Math.min(time, row.openedAt), Infinity);
  const previous = latest(rows.filter(row => row.submittedAt <= start - spacing));
  const earlier = previous.length >= minimum ? score(previous) : null;
  const state = !recent.total ? 'unknown' : recent.total < minimum ? 'collect'
    : !meetsThreshold(recent) ? 'practice' : earlier && meetsThreshold(earlier) ? 'reproduced' : 'retest';
  return { state, recent, earlier, example: exampleOf(current),
    latestAt: current[0] ? new Date(current[0].submittedAt).toISOString() : null };
}
