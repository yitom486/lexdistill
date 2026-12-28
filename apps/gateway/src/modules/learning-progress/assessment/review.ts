import { and, desc, eq, sql } from 'drizzle-orm';
import {
  EvidenceChangeSchema, type EvidenceChange, PendingQuestionsSchema, QuestionDecisionSchema, ReviewQuestionSchema, type ReviewQuestion,
} from '@lexdistill/protocol';
import { assessmentReviews as reviews, assessmentVersions as versions } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { ownedPaper } from './papers.js';
import { paperSnapshot } from './paper-snapshot.js';
import { answerSignature, invalid, type Scope, type StoredItem } from './item-versions.js';
import { blindStates } from './blind-check.js';
import { draftConflict } from '@lexdistill/learning';
import { libraryRows } from './library.js';

export function pendingQuestions(deps: RepoDeps, scope: Scope) {
  const pending = libraryRows(deps, scope).filter(q => q.state === 'pending' && q.provenance.kind === 'ai');
  const states = blindStates(deps, scope, new Set(pending.map(q => q.version.id)));
  const items = pending.map(q => ({
    versionId: q.version.id, conflict: draftConflict(q.content, q.provenance.evidence), blind: states.get(q.version.id) ?? null,
    content: q.content, provenance: q.provenance, createdAt: q.origin.createdAt,
  }));
  return PendingQuestionsSchema.parse({ ...scope, items });
}

type Decision = { requestId: string; action: 'approve' | 'reject' | 'dispute' | 'restore' };
/** Call only inside an immediate transaction after verifying ownership of the source or the graded paper. */
export function writeDecision(deps: RepoDeps, scope: Scope, item: StoredItem, input: Decision) {
  const { requestId, action } = input;
  const versionId = item.version.id;
  const state = action === 'approve' || action === 'restore' ? 'approved' : 'excluded';
  const result = QuestionDecisionSchema.parse({ requestId, versionId, state });
  const previous = deps.db.select().from(reviews).where(and(eq(reviews.userId, scope.userId),
    eq(reviews.language, scope.language), eq(reviews.requestId, requestId))).get();
  if (previous) {
    if (previous.action !== action || previous.versionId !== versionId || item.state !== state) {
      invalid('同一请求不能改变决定，或题目状态已更新，请刷新。');
    }
    return result;
  }
  const required = action === 'restore' ? 'excluded' : action === 'dispute' ? 'approved' : 'pending';
  if (item.state !== required) invalid('题目状态已更新，请重新读取。');
  if (action === 'approve' && libraryRows(deps, scope).some(other =>
    other.state === 'approved' && other.version.itemKey === item.version.itemKey)) {
    invalid('已有相同题面，请核对题库后决定是否弃用本题。');
  }
  if (action === 'restore') {
    const last = deps.db.select({ action: reviews.action }).from(reviews)
      .where(and(eq(reviews.userId, scope.userId), eq(reviews.language, scope.language), eq(reviews.versionId, versionId)))
      .orderBy(desc(sql`rowid`)).get();
    if (last?.action !== 'dispute') invalid('只有从原卷暂停统计的题目才能恢复。');
    const same = libraryRows(deps, scope).filter(v => v.version.itemKey === item.version.itemKey);
    if (same.some(v => v.version.id === versionId) && same.some(v => v.state === 'approved' &&
        answerSignature(v.content, scope.language) !== answerSignature(item.content, scope.language))) {
      invalid('当前题库中已有不同答案，请先核对来源。');
    }
  }
  const changed = deps.db.update(versions).set({ state }).where(and(
    eq(versions.id, versionId), eq(versions.userId, scope.userId), eq(versions.language, scope.language),
    eq(versions.state, required),
  )).returning({ id: versions.id }).get();
  if (!changed) invalid('题目状态已变化，请重新核对。');
  deps.db.insert(reviews).values({ ...scope, versionId, requestId, action, createdAt: nowIso() }).run();
  return result;
}

export function reviewQuestion(deps: RepoDeps, scope: Scope, raw: ReviewQuestion) {
  const input = ReviewQuestionSchema.parse(raw);
  return deps.sqlite.transaction(() => {
    const item = libraryRows(deps, scope).find(q => q.version.id === input.versionId && q.provenance.kind === 'ai');
    if (!item || !item.provenance.evidence) invalid('当前题库未找到可核对的 AI 题目依据。');
    const blind = blindStates(deps, scope, new Set([input.versionId])).get(input.versionId);
    if (blind?.verdict === 'running') invalid('正在独立盲答，请先等待完成或停止。');
    if (input.action === 'approve' && blind && blind.verdict !== 'agree' && blind.verdict !== 'cancelled') {
      invalid('盲答存在分歧或未得到有效结果，请核对待审核列表。');
    }
    const issue = draftConflict(item.content, item.provenance.evidence);
    if (input.action === 'approve' && issue) invalid(issue + ' 请弃用此题。');
    return writeDecision(deps, scope, item, input);
  }).immediate();
}

export function changeEvidence(deps: RepoDeps, scope: Scope, paperId: string, raw: EvidenceChange) {
  const input = EvidenceChangeSchema.parse(raw);
  return deps.sqlite.transaction(() => {
    const paper = ownedPaper(deps, scope, paperId);
    if (!paper.submittedAt) invalid('仅已交卷的原题可调整统计。');
    const item = paperSnapshot(deps, scope, paper).stored[input.ordinal];
    if (!item || item.version.id !== input.versionId) invalid('该版本与原卷题号不符。');
    return writeDecision(deps, scope, item, input);
  }).immediate();
}
