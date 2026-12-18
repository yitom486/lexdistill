import { and, desc, eq, isNull } from 'drizzle-orm';
import { assessReadingV1, readingAroundAdviceV1 } from '@lexdistill/learning-algorithms';
import { ReadingProfileSchema } from '@lexdistill/protocol';
import { nowIso } from '@lexdistill/shared';
import { assessmentModelRequests as requests, assessmentPapers as papers } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { assessmentEvents } from './assessment-events.js';
import { invalid, type Scope } from './item-versions.js';
import { owner } from './paper-snapshot.js';
import { unseenChecks } from './papers.js';
import { READING_SKILL } from './reading-checks.js';

export function readingProfile(deps: RepoDeps, scope: Scope) {
  if (scope.language !== 'en') invalid('当前阅读小测仅覆盖英语。');
  return deps.sqlite.transaction(() => {
    // Keep the reading report and outstanding coach previews independent of bank retry links.
    const events = assessmentEvents(deps, scope).flatMap(({ originId: _originId, tutorType: _tutorType, ...e }) =>
      e.judgment && e.skillId === READING_SKILL ? [{ ...e, judgment: e.judgment }] : []);
    const measure = assessReadingV1(events);
    const anchor = deps.db.select({ at: requests.finishedAt }).from(requests)
      .where(and(eq(requests.userId, scope.userId), eq(requests.language, scope.language),
        eq(requests.action, 'coach'), eq(requests.status, 'completed')))
      .orderBy(desc(requests.finishedAt)).get()?.at;
    const comparison = anchor ? readingAroundAdviceV1(events, anchor) : null;
    // A suggested fresh check must satisfy both the new-material window and the advice window.
    const nextCheckAt = comparison && (!measure.nextCheckAt || comparison.eligibleAt > measure.nextCheckAt)
      ? comparison.eligibleAt : measure.nextCheckAt;
    const openPaperId = deps.db.select({ id: papers.id }).from(papers)
      .where(and(owner(scope), eq(papers.mode, 'check'), isNull(papers.submittedAt))).get()?.id ?? null;
    const remaining = unseenChecks(deps, scope).length;
    const recommendation = openPaperId ? 'resume' : remaining < 3 ? 'exhausted' : !nextCheckAt ? 'start'
      : !measure.first.total && !comparison ? 'verify' : nextCheckAt > nowIso() ? 'wait'
      : !measure.first.total ? 'verify' : 'fresh';
    return ReadingProfileSchema.parse({ ...scope, ...measure, nextCheckAt, comparison, openPaperId, remaining, recommendation,
      inputVersion: evidenceHash(scope.userId, scope.language, events, openPaperId, remaining, comparison, measure.algorithmVersion) });
  })();
}
