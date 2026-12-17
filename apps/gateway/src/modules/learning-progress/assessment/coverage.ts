import { and, eq } from 'drizzle-orm';
import { matchesSyllabusSlot } from '@lexdistill/learning';
import {
  AssessmentSyllabusSchema, SyllabusCoverageSchema, type AssessmentSyllabus,
} from '@lexdistill/protocol';
import { assessmentOrigins as origins, assessmentVersions as versions, assessmentPaperItems as items } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { invalid, type Scope, type StoredItem } from './item-versions.js';
import { libraryRows } from './library.js';

export function openedMaterials({ db }: RepoDeps, scope: Scope) {
  return new Set(db.select({ key: versions.materialKey }).from(items)
    .innerJoin(origins, eq(origins.id, items.originId))
    .innerJoin(versions, eq(versions.id, origins.versionId))
    .where(and(eq(items.userId, scope.userId), eq(items.language, scope.language))).all().map(row => row.key));
}

// Each slot consumes a distinct material. Augmenting paths let a stricter row
// reclaim a scarce passage by moving another slot to its next valid match.
function assign(rows: AssessmentSyllabus['rows'], available: StoredItem[]) {
  const slots = rows.flatMap((row, index) => {
    const eligible = available.filter(({ content }) => matchesSyllabusSlot(row, content));
    return Array.from({ length: row.count }, () => ({ index, eligible }));
  });
  const owners = new Map<string, number>();
  const matches = new Map<number, StoredItem>();
  const reserve = (slot: number, visited: Set<string>): boolean => {
    for (const item of slots[slot]!.eligible) {
      const key = item.version.materialKey;
      if (visited.has(key)) continue;
      visited.add(key);
      const prior = owners.get(key);
      if (prior === undefined || reserve(prior, visited)) {
        owners.set(key, slot);
        matches.set(slot, item);
        return true;
      }
    }
    return false;
  };
  const order = slots.map((_, i) => i).sort((a,b) => slots[a]!.eligible.length - slots[b]!.eligible.length);
  for (const i of order) reserve(i, new Set());
  const byRow = rows.map((): StoredItem[] => []);
  slots.forEach(({ index }, i) => {
    const match = matches.get(i);
    if (match) byRow[index]!.push(match);
  });
  return byRow;
}

export function syllabusCoverage(deps: RepoDeps, scope: Scope, raw: AssessmentSyllabus) {
  const syllabus = AssessmentSyllabusSchema.parse(raw);
  if (syllabus.language !== scope.language) invalid('大纲与当前语种不一致。');
  return deps.sqlite.transaction(() => {
    const opened = openedMaterials(deps, scope);
    const eligible = libraryRows(deps, scope).filter(item => item.state === 'approved' &&
      (syllabus.materials === 'any' || !opened.has(item.version.materialKey)));
    const assigned = assign(syllabus.rows, eligible);
    const rows = syllabus.rows.map((row, i) => {
      const matches = assigned[i]!.map(({ content, version, origin, provenance }) => ({
        originId: origin.id, externalId: origin.externalId, revision: origin.revision,
        sourceKind: provenance.kind, label: provenance.label, level: content.level,
        openedBefore: opened.has(version.materialKey),
      }));
      return { ...row, matches, missing: row.count - matches.length };
    });
    return SyllabusCoverageSchema.parse({
      ...scope, token: evidenceHash('coverage-v1', scope.userId, scope.language, syllabus, rows), rows,
      total: rows.reduce((n,r) => n + r.count, 0), missing: rows.reduce((n,r) => n + r.missing, 0),
      totalPoints: rows.reduce((n,r) => n + r.count * r.points, 0),
    });
  })();
}

export function checkCoverage(deps: RepoDeps, scope: Scope, syllabus: AssessmentSyllabus, token: string) {
  const coverage = syllabusCoverage(deps, scope, syllabus);
  if (token !== coverage.token) invalid('大纲或匹配结果已变化，请重新检查覆盖。');
  return coverage;
}
