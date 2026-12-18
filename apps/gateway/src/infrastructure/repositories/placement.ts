import {
  startPlacementExam,
  finishPlacementExam,
  isPlacementRunId,
  getPlacementByRunId,
} from '../../modules/practice/persistence/placement.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createPlacementRepository(deps: RepoDeps) {
  return {
    startPlacementExam: startPlacementExam.bind(undefined, deps),
    finishPlacementExam: finishPlacementExam.bind(undefined, deps),
    isPlacementRun: isPlacementRunId.bind(undefined, deps),
    getPlacementByRunId: getPlacementByRunId.bind(undefined, deps),
    async countPlacementAttempts(userId: string, targetLevel: string): Promise<number> {
      try {
        const row = deps.sqlite
          .query(
            `SELECT COUNT(*) AS n FROM placement_exams
             WHERE user_id = ? AND target_level = ? AND status IN ('passed', 'failed')`
          )
          .get(userId, targetLevel) as { n: number } | null;
        return row?.n ?? 0;
      } catch {
        return 0;
      }
    },
  };
}
