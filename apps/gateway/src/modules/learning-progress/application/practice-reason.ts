import { hasRecentRetryMiss } from '@lexdistill/learning-algorithms';
import type { PracticeGroup } from '@lexdistill/protocol';

export const priority = {
  recheck: 0, 'transfer-practice': 1, practice: 2, transfer: 3, retest: 4, collect: 5, unknown: 6, reproduced: 7,
};

// A later independent set supersedes retry priority, without erasing the retry record.
export function practiceReason(group: PracticeGroup) {
  if (hasRecentRetryMiss(group)) return 'recheck';
  if (group.transfer?.state === 'practice') return 'transfer-practice';
  if (group.transfer?.state === 'collect') return 'transfer';
  return group.stage?.state ?? 'unknown';
}
