import { and, desc, eq, isNull, like, or, sql } from 'drizzle-orm';
import { TodayPracticeSchema, type TodayPractice } from '@lexdistill/protocol';
import { nowIso } from '@lexdistill/shared';
import { assessmentPapers as papers } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { activeTrack } from './active-track.js';
import type { Scope } from './item-versions.js';
import { nextPractice } from './next-practice.js';
import { owner, paperSnapshot } from './paper-snapshot.js';

// Recommended papers from either entry point share a daily slot. Manual papers do not consume it.
function resolve(deps: RepoDeps, scope: Scope, now: string, day: string): TodayPractice['result'] {
  const row = deps.db.select().from(papers).where(and(
    owner(scope), eq(papers.mode, 'practice'),
    or(isNull(papers.submittedAt), like(papers.submittedAt, day + '%')),
    sql`json_type(${papers.requestJson}, '$.practiceToken') = 'text'`,
  )).orderBy(desc(isNull(papers.submittedAt)), desc(papers.submittedAt), desc(papers.openedAt), desc(papers.id)).get();
  if (row) {
    const { saved, stored } = paperSnapshot(deps, scope, row);
    if (!saved) return { state: 'resume', paperId: row.id };
    const valid = saved.results.filter((_, i) => stored[i]?.state === 'approved');
    return { state: 'submitted', paperId: row.id, assistance: saved.assistance,
      total: valid.length, correct: valid.filter(Boolean).length };
  }
  const { plan } = nextPractice(deps, scope, now, 'daily');
  if (!plan) return { state: 'none' };
  return { state: 'suggested', plan: { ...plan,
    token: plan.token && evidenceHash('today-practice-v1', day, plan.token) } };
}

// Call inside a read snapshot or the opening transaction. Never change the frozen plan.
export function todayPractice(deps: RepoDeps, scope: Scope, now = nowIso()) {
  activeTrack(deps, scope);
  const day = now.slice(0,10);
  return TodayPracticeSchema.parse({ ...scope, day, result: resolve(deps, scope, now, day) });
}
