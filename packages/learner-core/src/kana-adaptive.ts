import { initFsrsState, scheduleNextReview, type FsrsState } from '@lexdistill/learning-algorithms';

export type KanaPracticeScriptType = 'HIRAGANA' | 'KATAKANA' | 'ROMAJI';

export interface AdaptiveKanaQueueOptions {
  types?: readonly string[];
  kanaIds?: readonly string[];
  scriptType?: KanaPracticeScriptType;
  limit?: number;
}

export interface KanaPracticeMemory {
  fsrs: FsrsState;
  consecutiveErrors: number;
}

export interface AdaptiveKanaCandidate {
  id: string;
  sortOrder: number;
  memory?: KanaPracticeMemory;
}

export function updateKanaPracticeMemory(
  current: KanaPracticeMemory | undefined,
  isCorrect: boolean,
  now: Date = new Date()
): KanaPracticeMemory {
  return {
    fsrs: scheduleNextReview(current?.fsrs ?? initFsrsState(now), isCorrect ? 'GOOD' : 'AGAIN', now),
    consecutiveErrors: isCorrect ? 0 : (current?.consecutiveErrors ?? 0) + 1,
  };
}

function reviewPriority(candidate: AdaptiveKanaCandidate, nowMs: number): number {
  const memory = candidate.memory;
  if (!memory || memory.fsrs.reps === 0) {
    return 4_000_000 - Math.min(candidate.sortOrder, 100_000);
  }

  const dueAtMs = Date.parse(memory.fsrs.dueAt);
  const hasDueAt = Number.isFinite(dueAtMs);
  const isDue = !hasDueAt || dueAtMs <= nowMs;
  const overdueHours = isDue && hasDueAt ? Math.max(0, (nowMs - dueAtMs) / 3_600_000) : 0;
  const dueInHours = !isDue && hasDueAt ? Math.max(0, (dueAtMs - nowMs) / 3_600_000) : 0;

  // 连错必须压过新题；历史遗忘过的题仍高于普通到期复习。
  if (memory.consecutiveErrors > 0) {
    return (
      6_000_000 +
      memory.consecutiveErrors * 100_000 +
      memory.fsrs.lapses * 10_000 +
      Math.min(overdueHours, 100_000)
    );
  }
  if (memory.fsrs.lapses > 0) {
    return 5_000_000 + (isDue ? Math.min(overdueHours, 100_000) : 100_000 / (1 + dueInHours));
  }
  if (isDue) {
    return 3_000_000 + Math.min(overdueHours, 100_000);
  }
  if (memory.fsrs.reps < 3) {
    return 2_000_000 - memory.fsrs.reps * 10_000 - Math.min(dueInHours, 100_000);
  }

  // 已连续答对且尚未到期的项目只作低优先级补位，避免每轮重复熟题。
  return 1_000_000 - Math.min(dueInHours, 100_000);
}

/**
 * 从课程候选中选择本轮题目。limit 为 0 时返回全部，但仍按自适应优先级排序。
 * 排序尾部使用课程顺序保证冷启动稳定，避免每次刷新都随机重复同一批题。
 */
export function selectAdaptiveKanaIds(
  candidates: readonly AdaptiveKanaCandidate[],
  limit = 10,
  now: Date = new Date()
): string[] {
  const nowMs = now.getTime();
  const count = limit > 0 && Number.isFinite(limit) ? Math.floor(limit) : candidates.length;

  return candidates
    .map((candidate) => ({ candidate, priority: reviewPriority(candidate, nowMs) }))
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.candidate.sortOrder - b.candidate.sortOrder ||
        a.candidate.id.localeCompare(b.candidate.id)
    )
    .slice(0, Math.min(Math.max(count, 0), candidates.length))
    .map(({ candidate }) => candidate.id);
}
