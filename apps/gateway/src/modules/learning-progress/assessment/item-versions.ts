import { and, eq, desc, sql } from 'drizzle-orm';
import {
  AssessmentContentSchema, AssessmentProvenanceSchema, AssessmentStateSchema,
  type AssessmentContent, type AssessmentProvenance, type TargetLanguageCode,
} from '@lexdistill/protocol';
import { assessmentOrigins as origins, assessmentVersions as versions } from '@lexdistill/storage-sqlite';
import { BusinessError } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';

export interface Scope { userId: string; language: TargetLanguageCode }
export type Origin = typeof origins.$inferSelect;
export type Version = typeof versions.$inferSelect;
export function invalid(message: string): never {
  throw new BusinessError('E_ASSESSMENT_INPUT', message, 'VALIDATION');
}

export function corrupt(): never {
  throw new BusinessError('E_ASSESSMENT_CORRUPT',
    '试卷、题目来源或评分记录不一致，已停止读取。请检查学习库或从备份核对。', 'DATABASE');
}

function originId(scope: Scope, sourceKey: string, externalId: string, revision: number, versionId: string) {
  return evidenceHash(scope.userId, scope.language, sourceKey, externalId, revision, versionId);
}

export function normalized(text: string) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
}

export function materialId(scope: Scope, text: string) {
  return evidenceHash(scope.language, normalized(text));
}

export function itemKeys(scope: Scope, content: AssessmentContent) {
  const prompt = normalized(content.prompt);
  const materialKey = materialId(scope, content.passage ?? content.prompt);
  return {
    id: evidenceHash('assessment-v1', scope.userId, scope.language, content),
    materialKey, itemKey: evidenceHash(scope.language, materialKey, prompt),
  };
}

export function itemFromRow(scope: Scope, version: Version, origin: Origin) {
  const q = AssessmentContentSchema.safeParse(JSON.parse(version.contentJson));
  const source = AssessmentProvenanceSchema.safeParse(JSON.parse(origin.provenanceJson));
  if (!q.success || !source.success) corrupt();
  const content = q.data;
  const provenance = source.data;
  const sourceKey = provenance.kind === 'file' ? 'file:' + evidenceHash(provenance.label, provenance.url)
    : provenance.kind === 'bundled' ? 'bundled:' + provenance.parser
    : 'ai:' + origin.externalId.replace(/-\d+$/, '');
  const keys = itemKeys(scope, content);
  if (version.userId !== scope.userId || version.language !== scope.language ||
      origin.userId !== scope.userId || origin.language !== scope.language || origin.versionId !== version.id ||
      keys.id !== version.id || keys.itemKey !== version.itemKey || keys.materialKey !== version.materialKey ||
      origin.sourceKey !== sourceKey || origin.id !== originId(scope, sourceKey, origin.externalId, origin.revision, version.id) ||
      !content.skillId.startsWith((scope.language === 'ja' ? 'jp' : scope.language) + '.') ||
      content.skillId !== version.skillId) corrupt();
  return { content, provenance, origin, version, state: AssessmentStateSchema.parse(version.state) };
}
export type StoredItem = ReturnType<typeof itemFromRow>;

export const isCurrentOrigin = sql`NOT EXISTS (SELECT 1 FROM assessment_origins newer
        WHERE newer.user_id=${origins.userId} AND newer.language=${origins.language}
        AND newer.source_key=${origins.sourceKey} AND newer.external_id=${origins.externalId}
        AND newer.revision>${origins.revision})`;

export function currentOrigin({ db }: RepoDeps, scope: Scope, sourceKey: string, externalId: string) {
  return db.select().from(origins).where(and(eq(origins.userId, scope.userId), eq(origins.language, scope.language),
    eq(origins.sourceKey, sourceKey), eq(origins.externalId, externalId))).orderBy(desc(origins.revision)).get();
}

/** Called inside an immediate transaction. Revisions append provenance, never overwrite prior paper content. */
export function registerItem(deps: RepoDeps, scope: Scope, sourceKey: string, externalId: string, raw: AssessmentContent,
  provenance: AssessmentProvenance, createdAt: string): Origin {
  const content = AssessmentContentSchema.parse(raw);
  if (!content.skillId.startsWith((scope.language === 'ja' ? 'jp' : scope.language) + '.')) invalid('考点与语种不符。');
  const keys = itemKeys(scope, content);
  const prior = currentOrigin(deps, scope, sourceKey, externalId);
  if (prior?.versionId === keys.id) return prior;
  const version = deps.db.select().from(versions).where(eq(versions.id, keys.id)).get();
  if (!version) {
    deps.db.insert(versions).values({
      ...scope, ...keys, skillId: content.skillId, contentJson: JSON.stringify(content),
      state: provenance.kind === 'ai' ? 'pending' : 'approved', createdAt,
    }).run();
  }
  const revision = (prior?.revision ?? 0) + 1;
  return deps.db.insert(origins).values({
    ...scope, id: originId(scope, sourceKey, externalId, revision, keys.id),
    sourceKey, externalId, revision, versionId: keys.id,
    provenanceJson: JSON.stringify(AssessmentProvenanceSchema.parse(provenance)), createdAt,
  }).returning().get();
}

export function answerSignature(content: AssessmentContent, language: string) {
  const values = content.type === 'choice' ? [content.options[content.answer.charCodeAt(0) - 65]!] : content.answers;
  return JSON.stringify(values.map(value => {
    const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
    return language === 'en' && content.type === 'fill' ? text.toLowerCase() : text;
  }).sort());
}
