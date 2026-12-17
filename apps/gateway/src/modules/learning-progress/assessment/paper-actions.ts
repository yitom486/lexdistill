import { eq } from 'drizzle-orm';
import {
  AnswerAssessmentSchema, AssessmentPaperSchema, GradedAssessmentSchema,
  type AnswerAssessment, type AssessmentPaper,
} from '@lexdistill/protocol';
import { assessmentPapers as papers, learnerProfiles } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { writeActivity } from '../persistence/activity-plan.js';
import { invalid, type Scope } from './item-versions.js';
import { ownedPaper } from './papers.js';
import { mark, paperSnapshot } from './paper-snapshot.js';

export function readPaper(deps: RepoDeps, scope: Scope, paperId: string): AssessmentPaper {
  const row = ownedPaper(deps, scope, paperId);
  const { stored, syllabus, requirements, saved, draft } = paperSnapshot(deps, scope, row);
  const base = {
    syllabus,
    ...scope, id: row.id, mode: row.mode, openedAt: row.openedAt, submittedAt: row.submittedAt,
    revision: row.revision, scorer: row.scorer, count: stored.length,
    items: stored.map(({ content: q, version, origin, provenance, state }) => ({
      type: q.type, skillId: q.skillId, level: q.level, prompt: q.prompt, passage: q.passage,
      options: q.type === 'choice' ? q.options : null,
      source: provenance.label, sourceKind: provenance.kind, sourceRevision: origin.revision,
      externalId: origin.externalId, versionId: version.id, state,
    })),
    answers: saved?.answers ?? draft?.answers ?? stored.map(() => ''),
    assistance: saved?.assistance ?? draft?.assistance ?? 'unknown',
  };
  if (!saved) return AssessmentPaperSchema.parse({ ...base, status: 'open' });
  const points = stored.map((_, i) => requirements?.[i]?.points ?? 1);
  return AssessmentPaperSchema.parse({ ...base, status: 'submitted',
    score: {
      earned: points.reduce((n, value, i) => n + (saved.results[i] ? value : 0), 0),
      possible: points.reduce((n, value) => n + value, 0),
    },
    review: stored.map(({ content, provenance }, index) => ({
      ...(provenance.evidence ? { evidence: provenance.evidence } : {}),
      correct: saved.results[index], explanation: content.explanation,
      answer: content.type === 'choice' ? content.answer : content.answers[0],
      ...(content.type === 'fill' && content.answers.length > 1 ? { variants: content.answers.slice(1) } : {}),
    })) });
}

function same(input: AnswerAssessment, previous: AnswerAssessment) {
  return input.revision === previous.revision && input.assistance === previous.assistance &&
    JSON.stringify(input.answers) === JSON.stringify(previous.answers);
}

export async function answerPaper(deps: RepoDeps, scope: Scope, paperId: string, raw: AnswerAssessment, action: 'draft' | 'submit') {
  const input = AnswerAssessmentSchema.parse(raw);
  ownedPaper(deps, scope, paperId);
  const profile = await deps.repo.getLearnerProfile(scope.userId, scope.language);
  if (!profile.ok) throw profile.error;
  return deps.sqlite.transaction(() => {
    const paper = ownedPaper(deps, scope, paperId);
    const { saved, draft, stored: items } = paperSnapshot(deps, scope, paper);
    if (saved) {
      if (action === 'submit' && same(input, saved)) return readPaper(deps, scope, paperId);
      invalid('试卷已交卷，不能修改原作答。');
    }
    if (draft && action === 'draft' && same(input, draft)) return readPaper(deps, scope, paperId);
    if (paper.revision !== input.revision) invalid('答卷已在其他窗口更新，请重新打开核对。');
    if (items.length !== input.answers.length) invalid('答案数量与试卷不符。');
    if (draft?.assistance === 'assisted' && input.assistance !== 'assisted') invalid('已记录使用帮助，本轮不能改为独立作答。');
    const results = items.map(({ content }, i) => {
      const answer = input.answers[i]!;
      return !answer && action === 'draft' ? false : mark(content, answer, scope.language);
    });
    const revision = paper.revision + 1;
    if (action === 'draft') {
      deps.db.update(papers).set({ draftJson: JSON.stringify(input), revision }).where(eq(papers.id, paperId)).run();
    } else {
      const submittedAt = nowIso();
      const record = GradedAssessmentSchema.parse({ ...input, results });
      deps.db.update(papers).set({ submissionJson: JSON.stringify(record), submittedAt, draftJson: null, revision })
        .where(eq(papers.id, paperId)).run();
      const active = deps.db.select({ lang: learnerProfiles.targetLanguage }).from(learnerProfiles)
        .where(eq(learnerProfiles.userId, scope.userId)).get();
      writeActivity(deps, scope.userId, { quizzes: items.length }, profile.value,
        active?.lang === 'ja' || active?.lang === 'ko' ? active.lang : 'en', scope.language, submittedAt.slice(0, 10));
    }
    return readPaper(deps, scope, paperId);
  }).immediate();
}
