import { and, asc, eq, inArray, like, min, sql } from 'drizzle-orm';
import { assessmentOrigins as origins, assessmentVersions as versions, assessmentPapers as papers } from '@lexdistill/storage-sqlite';
import { assessmentTutorType, type AssessmentContent, type PracticeEntry } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { corrupt, type Scope } from './item-versions.js';
import { firstArchived } from './archive.js';
import { owner, storedItems, verifyPaper } from './paper-snapshot.js';

function readingJudgment(content: AssessmentContent) {
  if (content.type !== 'choice' || content.options.join('|') !== 'True|False|Not Given') corrupt();
  switch (content.answer) {
    case 'A': return 'supported' as const;
    case 'B': return 'contradicted' as const;
    case 'C': return 'missing' as const;
    default: return corrupt();
  }
}

// The file may have been imported while a check was open, or in an older release.
// A later file cannot turn an already submitted independent answer into a familiar one.
function firstImports(deps: RepoDeps, scope: Scope, keys: string[]) {
  if (!keys.length) return new Map<string, string | null>();
  const rows = deps.db.select({ key: versions.materialKey, at: min(origins.createdAt) }).from(origins)
    .innerJoin(versions, eq(origins.versionId, versions.id))
    .where(and(eq(origins.userId, scope.userId), eq(origins.language, scope.language),
      like(origins.sourceKey, 'file:%'), inArray(versions.materialKey, keys)))
    .groupBy(versions.materialKey).all();
  const earliest = new Map(rows.map(row => [row.key, row.at]));
  for (const { key, at } of firstArchived(deps, scope, keys)) {
    const first = earliest.get(key);
    if (at && (!first || at < first)) earliest.set(key, at);
  }
  return earliest;
}

// Called within the same read transaction as the rest of the profile or history.
export function assessmentEvents(deps: RepoDeps, scope: Scope) {
  const rows = deps.db.select().from(papers).where(owner(scope))
    .orderBy(asc(papers.openedAt), sql`${papers}.rowid`).all();
  const grouped = storedItems(deps, scope);
  const keys = new Set(rows.filter(p => p.mode === 'check').flatMap(p =>
    grouped.get(p.id)?.map(q => q.version.materialKey) ?? []));
  const imported = firstImports(deps, scope, [...keys]);
  const encountered = new Set<string>();
  const materials = new Set<string>();
  const events = [];
  for (const paper of rows) {
    const { stored, saved } = verifyPaper(paper, grouped.get(paper.id));
    for (const [ordinal, { version, content, provenance, state, origin }] of stored.entries()) {
      const seen = encountered.has(version.itemKey);
      const importedAt = paper.mode === 'check' ? imported.get(version.materialKey) : null;
      const newMaterial = !materials.has(version.materialKey) &&
        !(importedAt && paper.submittedAt && importedAt <= paper.submittedAt);
      encountered.add(version.itemKey);
      materials.add(version.materialKey);
      if (!saved || !paper.submittedAt) continue;
      const correct = saved.results[ordinal]!;
      const answer = saved.answers[ordinal];
      const confusion = content.type === 'choice' && provenance.kind === 'bundled' && !correct
        ? content.answer === 'C' && answer === 'B' ? 'missing-as-false' as const
          : content.answer === 'B' && answer === 'C' ? 'false-as-missing' as const : null
        : null;
      events.push({
        ref: evidenceHash('assessment', scope.userId, scope.language, paper.id, ordinal),
        paperId: paper.id, ordinal, openedAt: paper.openedAt, submittedAt: paper.submittedAt, skillId: content.skillId,
        originId: origin.id, materialKey: version.materialKey, itemKey: version.itemKey, versionId: version.id, correct, seen, newMaterial,
        assistance: saved.assistance, confusion, state,
        tutorType: assessmentTutorType(content),
        task: { kind: provenance.kind, type: content.type, level: content.level },
        judgment: paper.mode === 'check' && provenance.kind === 'bundled' && provenance.parser === 'reading-v1'
          ? readingJudgment(content) : null,
      });
    }
  }
  return events;
}

export function archiveTimes(deps: RepoDeps, scope: Scope) {
  return new Map(firstArchived(deps, scope).map(({ key, at }) => [key, at]));
}

export function assessmentRecords(deps: RepoDeps, scope: Scope, archived = archiveTimes(deps, scope)): PracticeEntry[] {
  return assessmentTopicRecords(deps, scope, archived).map(row => row.entry);
}

export function assessmentTopicRecords(deps: RepoDeps, scope: Scope, archived = archiveTimes(deps, scope)) {
  const savedBy = (key: string, submittedAt: string) => {
    const at = archived.get(key);
    return at != null && at <= submittedAt;
  };
  return assessmentEvents(deps, scope).filter(e => e.state === 'approved').map(e => ({
    type: e.tutorType,
    entry: {
      source: 'assessment', ref: e.ref, skillId: e.skillId, day: e.submittedAt.slice(0, 10),
      target: { versionId: e.versionId, originId: e.originId, paperId: e.paperId, ordinal: e.ordinal,
        openedAt: e.openedAt, submittedAt: e.submittedAt,
        archived: savedBy(e.materialKey, e.submittedAt) },
      round: null, seen: e.seen ? 'repeat' : 'first-recorded', assistance: e.assistance,
      task: e.task, newMaterial: e.newMaterial,
      grading: 'key', correct: Number(e.correct), total: 1,
    } satisfies PracticeEntry,
  }));
}
