import { groupPracticeV1, hasRecentRetryMiss } from '@lexdistill/learning-algorithms';
import { NextPracticeSchema, PracticeSetSize } from '@lexdistill/protocol';
import { nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { archiveTimes, assessmentRecords } from './assessment-events.js';
import { openedMaterials } from './coverage.js';
import type { Scope, StoredItem } from './item-versions.js';
import { libraryRows } from './library.js';

const key = (skill: string, kind: string, type: string, level: string | null) =>
  JSON.stringify([skill, kind, type, level]);
const priority = { recheck: 0, 'transfer-practice': 1, practice: 2, transfer: 3, retest: 4, collect: 5, unknown: 6 };

function availableItems(deps: RepoDeps, scope: Scope) {
  const opened = openedMaterials(deps, scope);
  const pools = new Map<string, Map<string, StoredItem>>();
  for (const item of libraryRows(deps, scope)) {
    const { version, state, content, provenance } = item;
    if (state !== 'approved' || opened.has(version.materialKey)) continue;
    const id = key(content.skillId, provenance.kind, content.type, content.level);
    const pool = pools.get(id) ?? new Map<string, StoredItem>();
    if (!pool.has(version.materialKey)) pool.set(version.materialKey, item);
    pools.set(id, pool);
  }
  return pools;
}

// Run in one read snapshot for preview and inside the immediate opening transaction for confirmation.
export function nextPractice(deps: RepoDeps, scope: Scope, now = nowIso(), entry: 'daily' | 'report' = 'report') {
  const archived = archiveTimes(deps, scope);
  const groups = groupPracticeV1(assessmentRecords(deps, scope, archived))
    .filter(g => g.task?.kind !== 'bundled' && (entry !== 'daily' || g.conditions?.soloNew.total));
  if (!groups.length) return NextPracticeSchema.parse({ ...scope, plan: null });
  const pools = availableItems(deps, scope);
  const candidates = groups.flatMap(group => {
    const { skillId, task, stage, followUp, transfer } = group;
    if (!task || task.kind === 'bundled' || !stage) return [];
    // A later independent set supersedes this priority, without erasing the retry record.
    const reason = hasRecentRetryMiss(group)
      ? 'recheck' : transfer?.state === 'practice' ? 'transfer-practice'
      : transfer?.state === 'collect' ? 'transfer' : stage.state;
    if (reason === 'reproduced') return [];
    const { kind, type, level } = task;
    const id = key(skillId, kind, type, level);
    const checkingTransfer = reason === 'transfer' || reason === 'transfer-practice';
    const pool = Array.from(pools.get(id)?.values() ?? [])
      .filter(item => !checkingTransfer || !archived.has(item.version.materialKey));
    const available = pool.length;
    const retestAt = stage.state === 'retest' && stage.latestAt
      ? new Date(Date.parse(stage.latestAt) + 86_400_000).toISOString() : null;
    const eligibleAt = transfer?.state === 'collect' && (!retestAt || transfer.eligibleAt > retestAt)
      ? transfer.eligibleAt : retestAt;
    const status = available < PracticeSetSize ? 'short' : eligibleAt && eligibleAt > now ? 'waiting' : 'ready';
    const items = status === 'ready' ? pool.slice(0, PracticeSetSize).map(({ origin, provenance }) => ({
      originId: origin.id, externalId: origin.externalId, revision: origin.revision, label: provenance.label,
    })) : [];
    const recent = transfer && checkingTransfer ? transfer.recent : stage.recent;
    const plan = { skillId, kind, type, level, reason, recent, eligibleAt, status, available, items };
    const token = status === 'ready' ? evidenceHash('practice-plan-v3', scope.userId, scope.language, stage, followUp, transfer, plan) : null;
    const rank = (status === 'ready' ? 0 : 10) + priority[reason];
    return [{ rank, id, plan: { ...plan, token }, rate: recent.correct / (recent.total || 1) }];
  });
  candidates.sort((a,b) => a.rank - b.rank || a.rate - b.rate || a.id.localeCompare(b.id));
  return NextPracticeSchema.parse({ ...scope, plan: candidates[0]?.plan ?? null });
}
