import { and, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { readingExcerpts, MaxGenerationBatch, MaterialPreviewSchema, ReadingMaterialSchema, type ReadingMaterial } from '@lexdistill/protocol';
import { assessmentVersions as versions } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { invalid, itemKeys, materialId, type Scope } from './item-versions.js';
import { readingChecks } from './reading-checks.js';

export function previewMaterial(deps: RepoDeps, scope: Scope, raw: ReadingMaterial) {
  const material = ReadingMaterialSchema.parse(raw);
  const texts = readingExcerpts(material);
  const keys = new Set(texts.map(text => materialId(scope,text)));
  if (keys.size !== texts.length) invalid('选段内容重复，请移除重复的段落。');
  const exists = deps.db.select({ id: versions.id }).from(versions).where(and(
    eq(versions.userId, scope.userId), eq(versions.language, scope.language),
    inArray(versions.materialKey, [...keys]), ne(versions.state, 'excluded'),
  )).get();
  if (exists || (scope.language === 'en' && readingChecks.some(q => keys.has(itemKeys(scope, q.content).materialKey)))) {
    invalid('至少一段原文已有题目，请检查待审核列表和题库，或选择另一段。');
  }
  const token = evidenceHash('material-v1', scope.userId, scope.language, material);
  return MaterialPreviewSchema.parse({ ...scope, material, token });
}

export function materialSlots(deps: RepoDeps, scope: Scope, material: ReadingMaterial, token: string) {
  if (previewMaterial(deps, scope, material).token !== token) invalid('原文或来源已变化，请重新预览。');
  const skillId = (scope.language === 'ja' ? 'jp' : scope.language) + '.reading.detail';
  return readingExcerpts(material).map(() => ({ skillId, type: material.type, level: null }));
}

// The model may cite the excerpt, but must never supply or rewrite the stored source.
const response = z.object({
  questions: z.array(z.object({
    content: z.object({ passage: z.null() }).passthrough(),
    evidence: z.object({ kind: z.literal('quote'), quote: z.string().trim().min(2) }).strict(),
  }).strict()).min(1).max(MaxGenerationBatch),
}).strict();

export function attachMaterial(raw: unknown, material: ReadingMaterial) {
  const parsed = response.safeParse(raw);
  const excerpts = readingExcerpts(material);
  if (!parsed.success || parsed.data.questions.length !== excerpts.length) {
    invalid('每个选段须有一题和逐字引用，模型不得改写原文。整批未保存。');
  }
  return { questions: parsed.data.questions.map(({ content, evidence }, i) => ({
    content: { ...content, passage: excerpts[i]! }, evidence,
  })) };
}
