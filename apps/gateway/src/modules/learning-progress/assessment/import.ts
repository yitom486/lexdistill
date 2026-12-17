import { and, eq } from 'drizzle-orm';
import {
  AssessmentContentSchema, ImportReceiptSchema, QuestionFileSchema, QuestionPreviewSchema, type AssessmentContent,
  type AssessmentProvenance, type ImportLine, type QuestionFile,
} from '@lexdistill/protocol';
import { assessmentOrigins as origins, assessmentVersions as versions } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { answerSignature, currentOrigin, isCurrentOrigin, invalid, itemKeys, registerItem, type Scope } from './item-versions.js';
import { readFileItem, readQuestionFile } from './question-file.js';

const messages = {
  add: '新题', revision: '保留历史并新增修订', link: '已有相同内容，追加来源',
  historical: '旧版本，不覆盖现行题目', duplicate: '已在题库中',
};

function plan(deps: RepoDeps, scope: Scope, file: QuestionFile) {
  const { rows, digest } = readQuestionFile(file);
  const sourceKey = 'file:' + evidenceHash(file.label, file.url);
  const provenance: AssessmentProvenance = { kind: 'file', label: file.label, url: file.url, rights: file.rights,
    parser: file.format + '-v1', digest };
  const ids = new Set<string>();
  const stems = new Set<string>();
  const versionsAtPreview: (string | null)[] = [];
  const changes: { externalId: string; content: AssessmentContent }[] = [];
  const lines = rows.map((raw, index): ImportLine => {
    const row = index + 1;
    const item = readFileItem(scope, raw);
    const error = (message: string): ImportLine => ({ row, status: 'invalid', message, externalId: null, skillId: null, type: null });
    if (typeof item === 'string') return error(item);
    const { content, externalId } = item;
    if (ids.has(externalId)) return error('文件内题目 ID 重复');
    ids.add(externalId);
    const keys = itemKeys(scope, content);
    if (stems.has(keys.itemKey)) return error('同一文件包含重复题面');
    stems.add(keys.itemKey);
    const current = currentOrigin(deps, scope, sourceKey, externalId);
    versionsAtPreview.push(current?.id ?? null);
    const existing = deps.db.select().from(versions).where(eq(versions.id, keys.id)).get();
    if (existing && existing.state !== 'approved') return error('已有版本尚未审核或已被停用');
    const wasUsed = current && deps.db.select({ id: origins.id }).from(origins)
      .where(and(eq(origins.userId, scope.userId), eq(origins.language, scope.language), eq(origins.sourceKey, sourceKey),
        eq(origins.externalId, externalId), eq(origins.versionId, keys.id))).get();
    const status = current?.versionId === keys.id ? 'duplicate' : wasUsed ? 'historical' : current ? 'revision'
      : existing ? 'link' : 'add';
    if (status !== 'historical' && status !== 'duplicate') {
      const matching = deps.db.select({ originId: origins.id, content: versions.contentJson }).from(versions)
        .innerJoin(origins, eq(origins.versionId, versions.id))
        .where(and(eq(versions.userId, scope.userId), eq(versions.language, scope.language),
          eq(versions.itemKey, keys.itemKey), eq(versions.state, 'approved'),
          isCurrentOrigin)).all();
      const incoming = answerSignature(content, scope.language);
      if (matching.some(row => row.originId !== current?.id &&
          answerSignature(AssessmentContentSchema.parse(JSON.parse(row.content)), scope.language) !== incoming)) {
        return error('同题与其他现行来源的答案冲突，请先核对原题');
      }
      changes.push(item);
    }
    return { row, externalId, skillId: content.skillId, type: content.type, status, message: messages[status] };
  });
  const token = evidenceHash(scope.userId, scope.language, sourceKey, provenance, versionsAtPreview, lines);
  const preview = QuestionPreviewSchema.parse({ token, digest, lines, changes: changes.length,
    invalid: lines.filter(line => line.status === 'invalid').length });
  return { preview, changes, provenance, sourceKey };
}

export function previewFile(deps: RepoDeps, scope: Scope, input: QuestionFile) {
  return plan(deps, scope, QuestionFileSchema.parse(input)).preview;
}

export function commitFile(deps: RepoDeps, scope: Scope, input: QuestionFile, token: string) {
  const file = QuestionFileSchema.parse(input);
  return deps.sqlite.transaction(() => {
    const { preview, changes, provenance, sourceKey } = plan(deps, scope, file);
    if (preview.invalid) invalid('有未通过检查的题目，未写入任何内容。');
    if (changes.length && preview.token !== token) invalid('文件、来源或题库已变化，请重新预览。');
    const createdAt = nowIso();
    for (const item of changes) registerItem(deps, scope, sourceKey, item.externalId, item.content, provenance, createdAt);
    return ImportReceiptSchema.parse({ digest: preview.digest, created: changes.length,
      skipped: preview.lines.length - changes.length });
  }).immediate();
}
