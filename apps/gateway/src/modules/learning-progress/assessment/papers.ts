import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { BusinessError, generateId, nowIso } from '@lexdistill/shared';
import {
  OpenAssessmentSchema, type OpenAssessment,
} from '@lexdistill/protocol';
import {
  assessmentOrigins as origins, assessmentVersions as versions, assessmentPapers as papers,
  assessmentPaperItems as items,
} from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { corrupt, currentOrigin, invalid, itemFromRow, itemKeys, registerItem, type Scope } from './item-versions.js';
import { todayPractice } from './today-practice.js';
import { nextPractice } from './next-practice.js';
import { firstArchived } from './archive.js';
import { checkCoverage } from './coverage.js';
import { checkProvenance, readingChecks } from './reading-checks.js';
import { evidenceHash } from '../persistence/evidence-hash.js';

import { owner, paperHeader, paperSnapshot, scorer } from './paper-snapshot.js';

export function paperList({ db }: RepoDeps, scope: Scope) {
  return db.select({ id: papers.id, mode: papers.mode, openedAt: papers.openedAt, submittedAt: papers.submittedAt,
    requestId: papers.requestId, requestJson: papers.requestJson, scorer: papers.scorer, language: papers.language,
    revision: papers.revision, count: sql<number>`count(${items.ordinal})`,
    last: sql<number | null>`max(${items.ordinal})` }).from(papers)
    .leftJoin(items, and(eq(items.paperId, papers.id), eq(items.userId, scope.userId), eq(items.language, scope.language)))
    .where(owner(scope)).groupBy(papers.id).orderBy(desc(papers.openedAt), desc(papers.id)).all().map(row => {
      if (row.last !== row.count - 1) corrupt();
      return paperHeader(row, row.count).summary;
    });
}

export function ownedPaper({ db }: RepoDeps, scope: Scope, paperId: string) {
  const row = db.select().from(papers).where(and(owner(scope), eq(papers.id, paperId))).get();
  if (!row) throw new BusinessError('E_PAPER_NOT_FOUND', '未找到当前学员和语种的试卷。', 'LEARNER_STATE');
  if (row.scorer !== scorer) corrupt();
  return row;
}

export function unseenChecks(deps: RepoDeps, scope: Scope) {
  // Registering a built-in passage and opening its first paper are atomic.
  // An imported copy also exposes the material, even without a submitted paper.
  const checks = readingChecks.map(row => ({ ...row, key: itemKeys(scope, row.content).materialKey }));
  const exposed = new Set(deps.db.selectDistinct({ key: versions.materialKey }).from(versions)
    .where(and(eq(versions.userId, scope.userId), eq(versions.language, scope.language),
      inArray(versions.materialKey, checks.map(q => q.key)))).all().map(row => row.key));
  for (const { key } of firstArchived(deps, scope, checks.map(q => q.key))) exposed.add(key);
  return checks.filter(row => !exposed.has(row.key))
    .map(row => ({ ...row, order: evidenceHash(scope.userId, row.externalId) }))
    .sort((a, b) => a.order < b.order ? -1 : 1);
}

function selectCheck(deps: RepoDeps, scope: Scope, request: Extract<OpenAssessment, { mode: 'check' }>, now: string) {
  if (scope.language !== 'en') invalid('当前阅读小测仅提供英语材料。');
  const open = deps.db.select({ id: papers.id }).from(papers)
    .where(and(owner(scope), eq(papers.mode, 'check'), isNull(papers.submittedAt))).get();
  if (open) invalid('有一份阅读小测尚未交卷，请先继续这份小测。');
  if (request.repeatPaperId) {
    const previous = ownedPaper(deps, scope, request.repeatPaperId);
    if (!previous.submittedAt || previous.mode !== 'check') invalid('只能重练已提交的阅读小测。');
    return paperSnapshot(deps, scope, previous).stored.map(item => {
      if (item.state !== 'approved') invalid('原卷有题目已停用，请改用新材料。');
      return item.origin.id;
    });
  }
  const pool = unseenChecks(deps, scope);
  if (pool.length < 3) invalid('未见材料不足三篇。可以回顾已交卷的题目，重做会单独统计。');
  // Include both distinctions on a first check. Preserve the shuffled order, and let the
  // third item use any answer so the key is not a predictable one-of-each permutation.
  const selected = new Set<typeof pool[number]>();
  const previousCheck = deps.db.select({ id: papers.id }).from(papers)
    .where(and(owner(scope), eq(papers.mode, 'check'))).get();
  if (!previousCheck) {
    for (const key of ['B', 'C']) {
      const row = pool.find(q => q.content.type === 'choice' && q.content.answer === key);
      if (row) selected.add(row);
    }
  }
  for (const row of pool) {
    if (selected.size === 3) break;
    selected.add(row);
  }
  return pool.filter(row => selected.has(row)).map(row =>
    registerItem(deps, scope, 'bundled:reading-v1', row.externalId, row.content, checkProvenance, now).id);
}

function selectBankItems(deps: RepoDeps, scope: Scope, ids: string[]) {
  const rows = deps.db.select({ origin: origins, version: versions }).from(origins)
    .innerJoin(versions, eq(versions.id, origins.versionId)).where(and(eq(origins.userId, scope.userId),
      eq(origins.language, scope.language), inArray(origins.id, ids))).all();
  if (rows.length !== ids.length || new Set(rows.map(row => row.version.itemKey)).size !== ids.length) {
    invalid('题目缺失、重复或不属于当前题库。');
  }
  for (const { origin, version } of rows) {
    const stored = itemFromRow(scope, version, origin);
    if (stored.state !== 'approved' || stored.provenance.kind === 'bundled' ||
        currentOrigin(deps, scope, origin.sourceKey, origin.externalId)?.id !== origin.id) {
      invalid('题目尚未确认、已被更正或已停用。');
    }
  }
  return ids;
}

function requestedItems(deps: RepoDeps, scope: Scope, request: OpenAssessment, now: string) {
  if (request.mode === 'check') return selectCheck(deps, scope, request, now);
  if ('practiceToken' in request) {
    const daily = request.practiceDay ? todayPractice(deps, scope, now) : null;
    const plan = !daily ? nextPractice(deps, scope, now).plan :
      daily.day === request.practiceDay && daily.result.state === 'suggested' ? daily.result.plan : null;
    if (!plan || plan.token !== request.practiceToken ||
        plan.items.some((item,i) => request.origins[i] !== item.originId)) {
      invalid('练习推荐已经变化，请刷新后再确认。');
    }
  }
  if ('origins' in request) return selectBankItems(deps, scope, request.origins);
  const coverage = checkCoverage(deps, scope, request.syllabus, request.coverageToken);
  if (coverage.missing) invalid('大纲仍有缺口，请补齐并审核后再组卷。');
  return selectBankItems(deps, scope, coverage.rows.flatMap(row => row.matches.map(m => m.originId)));
}

export function openPaper(deps: RepoDeps, scope: Scope, raw: OpenAssessment) {
  const request = OpenAssessmentSchema.parse(raw);
  return deps.sqlite.transaction(() => {
    const requestJson = JSON.stringify(request);
    const previous = deps.db.select().from(papers).where(and(owner(scope), eq(papers.requestId, request.requestId))).get();
    if (previous) {
      if (requestJson !== previous.requestJson) invalid('相同开卷请求不能修改题目或模式。');
      return previous.id;
    }
    const openedAt = nowIso();
    const ids = requestedItems(deps, scope, request, openedAt);
    const id = generateId('paper');
    deps.db.insert(papers).values({ id, ...scope, requestId: request.requestId, requestJson, mode: request.mode,
      openedAt, scorer }).run();
    deps.db.insert(items).values(ids.map((originId, ordinal) => ({ ...scope, paperId: id, ordinal, originId }))).run();
    return id;
  }).immediate();
}
