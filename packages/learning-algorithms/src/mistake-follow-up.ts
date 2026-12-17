import type { PracticeEntry, PracticeFollowUp } from '@lexdistill/protocol';

type Target = NonNullable<PracticeEntry['target']>;
type Attempt = { target: Target; solo: boolean; correct: boolean; kind: NonNullable<PracticeEntry['task']>['kind'] };
const day = 86_400_000;

// Index all submitted repeats once. Even assisted attempts restart the spacing clock.
export function indexRepeats(entries: readonly PracticeEntry[]) {
  const repeats = new Map<string, Attempt[]>();
  for (const { target, task, seen, assistance, correct } of entries) {
    if (!target || !task || seen !== 'repeat') continue;
    const rows = repeats.get(target.versionId) ?? [];
    rows.push({ target, solo: assistance === 'declared-solo', correct: correct === 1, kind: task.kind });
    repeats.set(target.versionId, rows);
  }
  return repeats;
}

function laterSuccess(a: Target, b: Target) {
  return Date.parse(a.submittedAt) - Date.parse(b.submittedAt) ||
    b.paperId.localeCompare(a.paperId) || b.ordinal - a.ordinal;
}

export function repeatEvidence(independent: readonly PracticeEntry[], repeats: ReturnType<typeof indexRepeats>) {
  let anchor: Target | undefined;
  const retention = { correct: 0, total: 0 };
  const result: PracticeFollowUp = { missed: 0, tested: 0, corrected: 0, lastMissAt: null, next: null };
  for (const { target, task, correct } of independent) {
    if (!target || !task) continue;
    let success: Target | undefined;
    let lastSubmission = Date.parse(target.submittedAt);
    let latest: Attempt | undefined;
    const attempts = repeats.get(target.versionId) ?? [];
    attempts.sort((a,b) => Date.parse(a.target.openedAt) - Date.parse(b.target.openedAt)
      || Date.parse(b.target.submittedAt) - Date.parse(a.target.submittedAt)
      || a.target.paperId.localeCompare(b.target.paperId));
    for (const attempt of attempts) {
      if (attempt.solo && attempt.kind === task.kind && Date.parse(attempt.target.openedAt) >= lastSubmission + day) {
        latest = attempt;
        // Another pass on this same question must not erase later transfer evidence.
        success = attempt.correct ? success ?? attempt.target : undefined;
      }
      lastSubmission = Math.max(lastSubmission, Date.parse(attempt.target.submittedAt));
    }
    if (success && (!anchor || laterSuccess(success, anchor) > 0)) anchor = success;
    if (correct === 1 && latest) {
      retention.total++;
      if (latest.correct) retention.correct++;
    }
    if (correct !== 0) continue;
    result.missed++;
    if (latest) {
      result.tested++;
      if (latest.correct) {
        result.corrected++;
        continue;
      }
      if (!result.lastMissAt || latest.target.submittedAt > result.lastMissAt) result.lastMissAt = latest.target.submittedAt;
    }
    const eligibleAt = new Date(lastSubmission + day).toISOString();
    const { paperId, ordinal, originId } = target;
    if (!result.next || eligibleAt < result.next.eligibleAt ||
      (eligibleAt === result.next.eligibleAt && originId < result.next.originId)) {
      result.next = { paperId, ordinal, originId, eligibleAt };
    }
  }
  return { followUp: result, retention, anchor };
}
