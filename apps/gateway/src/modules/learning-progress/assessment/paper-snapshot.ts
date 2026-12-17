import { and, asc, eq } from 'drizzle-orm';
import { gradeObjectiveAnswer, matchesSyllabusSlot } from '@lexdistill/learning';
import {
  OpenAssessmentSchema, AnswerAssessmentSchema, GradedAssessmentSchema, AssessmentListItemSchema,
  type AssessmentContent,
} from '@lexdistill/protocol';
import {
  assessmentOrigins as origins, assessmentVersions as versions, assessmentPapers as papers,
  assessmentPaperItems as items,
} from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { corrupt, invalid, itemFromRow, type Scope, type StoredItem } from './item-versions.js';

export type PaperRow = typeof papers.$inferSelect;
export const scorer = 'objective-v1';
export const owner = ({ userId, language }: Scope) => and(eq(papers.userId, userId), eq(papers.language, language));

/** Keep this scorer stable for existing papers when adding a future rubric. */
export function mark(content: AssessmentContent, answer: string, language: string) {
  if (!answer.trim()) invalid('请答完所有题目再交卷。');
  if (content.type === 'choice') {
    if (!/^[A-H]$/.test(answer) || answer.charCodeAt(0) - 65 >= content.options.length) invalid('选择了不存在的选项。');
    return answer === content.answer;
  }
  const graded = gradeObjectiveAnswer({ language, type: 'FILL_BLANK', correctAnswer: content.answers[0],
    acceptableVariants: content.answers.slice(1) }, answer);
  if (!graded.authoritative) invalid('缺少可靠判分依据。');
  return graded.isCorrect;
}

// Fetch item rows separately so a large submission is not repeated for every question.
// A missing origin, owner mismatch or a hole in the ordinal sequence must never hide an answer.
export function storedItems({ db }: RepoDeps, scope: Scope, id?: string) {
  const rows = db.select({ item: items, origin: origins, version: versions }).from(items)
    .innerJoin(papers, eq(papers.id, items.paperId))
    .leftJoin(origins, eq(items.originId, origins.id)).leftJoin(versions, eq(origins.versionId, versions.id))
    .where(and(owner(scope), id === undefined ? undefined : eq(papers.id, id)))
    .orderBy(asc(items.paperId), asc(items.ordinal)).all();
  const grouped = new Map<string, StoredItem[]>();
  const parsed = new Map<string, StoredItem>();
  for (const { item, origin, version } of rows) {
    const bucket = grouped.get(item.paperId) ?? [];
    if (!origin || !version || item.ordinal !== bucket.length || item.userId !== scope.userId ||
        item.language !== scope.language) corrupt();
    const stored = parsed.get(origin.id) ?? itemFromRow(scope, version, origin);
    parsed.set(origin.id, stored);
    bucket.push(stored);
    grouped.set(item.paperId, bucket);
  }
  return grouped;
}

export function paperHeader(row: Pick<PaperRow, 'id' | 'requestJson' | 'requestId' | 'mode' | 'scorer' | 'openedAt'
  | 'submittedAt' | 'revision' | 'language'>, count: number) {
  const { id, mode, openedAt, submittedAt, revision } = row;
  const summary = AssessmentListItemSchema.safeParse({ id, mode, openedAt, submittedAt, count, revision });
  const parsed = OpenAssessmentSchema.safeParse(JSON.parse(row.requestJson));
  if (!summary.success || !parsed.success || row.scorer !== scorer ||
      (submittedAt && Date.parse(submittedAt) < Date.parse(openedAt))) corrupt();
  const request = parsed.data;
  const syllabus = 'syllabus' in request ? request.syllabus : null;
  const requirements = syllabus?.rows.flatMap(r => Array.from({ length: r.count }, () => r));
  if (request.requestId !== row.requestId || request.mode !== mode ||
      (syllabus && (syllabus.language !== row.language || requirements?.length !== count)) ||
      ('origins' in request && request.origins.length !== count) ||
      (request.mode === 'check' && (count !== 3 || row.language !== 'en'))) corrupt();
  return { summary: summary.data, request, syllabus, requirements };
}

/** One verification path for the student view, resumption, grading and evidence replay. */
export function verifyPaper(row: PaperRow, stored: StoredItem[] = []) {
  const { request, syllabus, requirements } = paperHeader(row, stored.length);
  if (new Set(stored.map(q => q.version.itemKey)).size !== stored.length ||
      (requirements && new Set(stored.map(q => q.version.materialKey)).size !== stored.length)) corrupt();
  for (const [i, q] of stored.entries()) {
    const r = requirements?.[i];
    if (q.state === 'pending' || (q.provenance.kind === 'bundled') !== (request.mode === 'check') ||
        ('origins' in request && request.origins[i] !== q.origin.id) ||
        (r && !matchesSyllabusSlot(r, q.content))) corrupt();
  }
  const entry = row.submissionJson ?? row.draftJson;
  const saved = row.submissionJson ? GradedAssessmentSchema.safeParse(JSON.parse(row.submissionJson)) : null;
  const draft = row.draftJson ? AnswerAssessmentSchema.safeParse(JSON.parse(row.draftJson)) : null;
  if ((saved && !saved.success) || (draft && !draft.success) || Boolean(saved) !== Boolean(row.submittedAt) ||
      (saved && draft) || (!entry && row.revision !== 0)) corrupt();
  const result = saved?.data ?? draft?.data;
  if (result) {
    if (result.revision + 1 !== row.revision || result.answers.length !== stored.length) corrupt();
    for (const [i, answer] of result.answers.entries()) {
      if (draft && !answer) continue;
      let correct: boolean;
      try { correct = mark(stored[i]!.content, answer, row.language); }
      catch { corrupt(); }
      if (saved && saved.data.results[i] !== correct) corrupt();
    }
  }
  return { stored, syllabus, requirements, saved: saved?.data, draft: draft?.data };
}

export function paperSnapshot(deps: RepoDeps, scope: Scope, row: PaperRow) {
  return verifyPaper(row, storedItems(deps, scope, row.id).get(row.id));
}
