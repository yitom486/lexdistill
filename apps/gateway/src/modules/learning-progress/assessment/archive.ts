import { and, desc, eq, inArray, max, min } from 'drizzle-orm';
import {
  ArchiveMaterialSchema, ArchivedHeadingSchema, ArchivedCatalogSchema, ArchivedMaterialSchema, type ArchiveMaterial,
} from '@lexdistill/protocol';
import { readingMaterials as records } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { corrupt, invalid, materialId, type Scope } from './item-versions.js';

const owner = (s: Scope) => and(eq(records.userId, s.userId), eq(records.language, s.language));
const heading = {
  id: records.id, label: records.label, url: records.url, rights: records.rights,
  revision: records.revision, category: records.category, createdAt: records.createdAt,
};
function keys(scope: Scope, material: ArchiveMaterial) {
  return {
    id: evidenceHash('archive-v1', scope.userId, scope.language, material),
    sourceKey: evidenceHash(material.label, material.url),
    materialKey: materialId(scope, material.text),
  };
}

function verified(scope: Scope, row: typeof records.$inferSelect) {
  const { label, url, rights, category, body: text } = row;
  const parsed = ArchiveMaterialSchema.safeParse({ label, url, rights, category, text });
  if (!parsed.success) corrupt();
  const expected = keys(scope, parsed.data);
  if (row.id !== expected.id || row.sourceKey !== expected.sourceKey || row.materialKey !== expected.materialKey) corrupt();
  return parsed.data;
}

export function archive(deps: RepoDeps, scope: Scope, input: ArchiveMaterial) {
  const material = ArchiveMaterialSchema.parse(input);
  const { text, ...meta } = material;
  const identity = keys(scope, material);
  return deps.sqlite.transaction(() => {
    const prior = deps.db.select().from(records).where(and(owner(scope), eq(records.id, identity.id))).get();
    if (prior) {
      verified(scope, prior);
      return ArchivedHeadingSchema.parse({ ...meta, id: prior.id, revision: prior.revision, createdAt: prior.createdAt });
    }
    const last = deps.db.select({ n: max(records.revision) }).from(records)
      .where(and(owner(scope), eq(records.sourceKey, identity.sourceKey))).get();
    const row = deps.db.insert(records).values({
      ...scope, ...identity, ...meta, body: text, revision: (last?.n ?? 0) + 1, createdAt: nowIso(),
    }).returning(heading).get();
    return ArchivedHeadingSchema.parse(row);
  }).immediate();
}

export function archivedCatalog(deps: RepoDeps, scope: Scope) {
  const items = deps.db.select(heading).from(records).where(owner(scope))
    .orderBy(desc(records.createdAt), desc(records.revision), desc(records.id)).all();
  return ArchivedCatalogSchema.parse({ ...scope, items });
}

export function archivedMaterial(deps: RepoDeps, scope: Scope, id: string) {
  const row = deps.db.select().from(records).where(and(owner(scope), eq(records.id, id))).get();
  if (!row) invalid('当前学员和语种下找不到这份原文。');
  return ArchivedMaterialSchema.parse({ ...scope, id, material: verified(scope, row), revision: row.revision });
}

export function firstArchived(deps: RepoDeps, scope: Scope, keys?: string[]) {
  return deps.db.select({ key: records.materialKey, at: min(records.createdAt) }).from(records)
    .where(and(owner(scope), keys && inArray(records.materialKey, keys))).groupBy(records.materialKey).all();
}
