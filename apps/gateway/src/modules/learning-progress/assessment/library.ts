import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { AssessmentLibrarySchema, type LibraryItem } from '@lexdistill/protocol';
import { assessmentOrigins as origins, assessmentVersions as versions, assessmentPapers as papers,
  assessmentPaperItems as items } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { isCurrentOrigin, itemFromRow, type Scope } from './item-versions.js';

export function libraryRows(deps: RepoDeps, scope: Scope) {
  return deps.db.select({ origin: origins, version: versions }).from(origins)
    .innerJoin(versions, eq(origins.versionId, versions.id))
    .where(and(eq(origins.userId, scope.userId), eq(origins.language, scope.language),
      isCurrentOrigin,
      sql`json_extract(${origins.provenanceJson}, '$.kind') != 'bundled'`))
    .orderBy(desc(origins.createdAt), desc(origins.id)).all().map(row => itemFromRow(scope, row.version, row.origin));
}

/** No stems, answer keys or draft responses on the catalog endpoint. */
export function library(deps: RepoDeps, scope: Scope) {
  const counts = new Map(deps.db.select({ key: versions.itemKey, n: sql<number>`count(*)` })
    .from(papers).innerJoin(items, eq(items.paperId, papers.id)).innerJoin(origins, eq(items.originId, origins.id))
    .innerJoin(versions, eq(origins.versionId, versions.id)).where(and(eq(papers.userId, scope.userId), eq(papers.language, scope.language), isNotNull(papers.submittedAt)))
    .groupBy(versions.itemKey).all().map(row => [row.key, row.n]));
  const byVersion = new Map<string, LibraryItem>();
  for (const { origin, version, content, provenance, state } of libraryRows(deps, scope)) {
    const { evidence: _hidden, ...publicProvenance } = provenance;
    const source = { id: origin.id, externalId: origin.externalId, revision: origin.revision, createdAt: origin.createdAt, provenance: publicProvenance };
    const current = byVersion.get(version.id);
    if (current) current.origins.push(source);
    else byVersion.set(version.id, {
      versionId: version.id, type: content.type, state, skillId: content.skillId, level: content.level,
      practiceCount: counts.get(version.itemKey) ?? 0, itemKey: version.itemKey, materialKey: version.materialKey, origins: [source],
    });
  }
  return AssessmentLibrarySchema.parse({ ...scope, items: [...byVersion.values()] });
}
