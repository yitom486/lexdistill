import { z } from 'zod';
import { TargetLanguageSchema } from './profile.js';

const id = z.string().min(1).max(128).regex(/^[\w.-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const plain = (limit: number) => z.string().trim().min(1).max(limit).refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s));
const answer = plain(500);
const options = z.array(answer).min(2).max(8);
export const AssessmentSkillSchema = z.string().max(100).regex(/^(en|jp|ko)\.[a-z][a-z0-9_]*(\.[a-z][a-z0-9_-]*){0,5}$/);
export const AssessmentKindSchema = z.enum(['choice', 'fill']);
export const AssessmentStateSchema = z.enum(['pending', 'approved', 'excluded']);
export const AssessmentModeSchema = z.enum(['check', 'practice', 'exam']);
export const AssessmentAssistanceSchema = z.enum(['unknown', 'declared-solo', 'assisted']);

const stem = z.object({
  skillId: AssessmentSkillSchema, passage: plain(8000).nullable(), prompt: plain(1000),
  level: plain(40).nullable(),
}).strict();
const rubric = { explanation: plain(2000) };
export const AssessmentContentSchema = z.discriminatedUnion('type', [
  stem.extend({ type: z.literal('choice'), options, answer: z.string().regex(/^[A-H]$/), ...rubric }),
  stem.extend({ type: z.literal('fill'), answers: z.array(answer).min(1).max(10), ...rubric }),
]).superRefine((q, ctx) => {
  if (q.type === 'choice') {
    if (q.answer.charCodeAt(0) - 65 >= q.options.length) ctx.addIssue({ code: 'custom', message: '正确选项不在选项列表中' });
    const values = q.options.map(v => v.normalize('NFKC').trim().replace(/\s+/g, ' '));
    if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', message: '选项内容重复' });
  }
  if (q.skillId.includes('.reading.') && !q.passage) ctx.addIssue({ code: 'custom', message: '阅读题缺少原文' });
});
export type AssessmentContent = z.infer<typeof AssessmentContentSchema>;

export const QuestionEvidenceSchema = z.object({
  kind: z.enum(['quote', 'gap', 'rule']), quote: plain(1000).nullable(),
}).strict();
const storedEvidence = z.union([
  QuestionEvidenceSchema,
  z.object({ kind: z.literal('inferred'), quote: z.null() }).strict(),
]);
export const AssessmentProvenanceSchema = z.object({
  kind: z.enum(['bundled', 'file', 'ai']), label: plain(180), rights: plain(200), digest: hash,
  url: z.string().url().max(1000).nullable(), parser: id, model: plain(200).optional(),
  runtime: id.optional(), effort: plain(180).nullable().optional(), evidence: storedEvidence.optional(),
}).strict();
export type AssessmentProvenance = z.infer<typeof AssessmentProvenanceSchema>;

export const SyllabusRowSchema = z.object({
  skillId: AssessmentSkillSchema, type: AssessmentKindSchema,
  level: z.string().min(1).max(40).regex(/^[\p{L}\p{N}_.+-]+$/u).nullable(),
  count: z.number().int().min(1).max(50), points: z.number().int().min(1).max(100),
}).strict();
export const AssessmentSyllabusSchema = z.object({
  language: TargetLanguageSchema, title: plain(100), version: plain(40), source: plain(160),
  materials: z.enum(['unopened', 'any']), rows: z.array(SyllabusRowSchema).min(1).max(20),
}).strict().superRefine((value, ctx) => {
  const local = (value.language === 'ja' ? 'jp' : value.language) + '.';
  const keys = new Set(value.rows.map(row => JSON.stringify([row.skillId, row.type, row.level])));
  if (keys.size !== value.rows.length || value.rows.some(row => !row.skillId.startsWith(local))) {
    ctx.addIssue({ code: 'custom', message: '请合并重复的要求并核对考点语种。' });
  }
  if (value.rows.reduce((n, row) => n + row.count, 0) > 50) {
    ctx.addIssue({ code: 'custom', message: '单卷最多 50 题。' });
  }
});
export type AssessmentSyllabus = z.infer<typeof AssessmentSyllabusSchema>;
const match = z.object({
  originId: hash, externalId: plain(160), revision: z.number().int().positive(),
  sourceKind: AssessmentProvenanceSchema.shape.kind, label: plain(180), level: plain(40).nullable(),
  openedBefore: z.boolean(),
}).strict();
export const SyllabusCoverageSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, token: hash,
  total: z.number().int().min(1).max(50), totalPoints: z.number().int().positive(),
  missing: z.number().int().min(0).max(50),
  rows: z.array(SyllabusRowSchema.extend({
    matches: z.array(match), missing: z.number().int().min(0).max(50),
  })).min(1).max(20),
}).strict().refine(v =>
  v.rows.every(r => r.matches.length + r.missing === r.count) &&
  v.rows.reduce((n,r) => n + r.count, 0) === v.total &&
  v.rows.reduce((n,r) => n + r.missing, 0) === v.missing &&
  v.rows.reduce((n,r) => n + r.count * r.points, 0) === v.totalPoints);
export type SyllabusCoverage = z.infer<typeof SyllabusCoverageSchema>;

export const PracticeSetSize = 3;
export const NextPracticeSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema,
  plan: z.object({
    skillId: AssessmentSkillSchema, kind: z.enum(['file','ai']), type: AssessmentKindSchema, level: plain(40).nullable(),
    reason: z.enum(['practice','collect','unknown','retest','recheck','transfer','transfer-practice']),
    recent: z.object({ correct: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).strict(),
    available: z.number().int().nonnegative(), eligibleAt: z.string().datetime().nullable(),
    status: z.enum(['ready','short','waiting']), token: hash.nullable(),
    items: z.array(match.pick({ originId: true, externalId: true, revision: true, label: true })).max(PracticeSetSize),
  }).strict().refine(p => p.recent.correct <= p.recent.total && (p.status === 'ready'
    ? !!p.token && p.items.length === PracticeSetSize && p.available >= PracticeSetSize &&
      new Set(p.items.map(i => i.originId)).size === PracticeSetSize
    : !p.token && !p.items.length && (p.status === 'short' ? p.available < PracticeSetSize : !!p.eligibleAt))).nullable(),
}).strict();

export type RecommendedPractice = NonNullable<z.infer<typeof NextPracticeSchema>['plan']>;
export const TodayPracticeSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, day: z.string().date(),
  result: z.discriminatedUnion('state', [
    z.object({ state: z.literal('none') }).strict(),
    z.object({ state: z.literal('suggested'), plan: NextPracticeSchema.shape.plan.unwrap() }).strict(),
    z.object({ state: z.literal('resume'), paperId: id }).strict(),
    z.object({
      state: z.literal('submitted'), paperId: id, assistance: AssessmentAssistanceSchema,
      correct: z.number().int().min(0).max(PracticeSetSize), total: z.number().int().min(0).max(PracticeSetSize),
    }).strict(),
  ]),
}).strict().refine(({ result }) => result.state !== 'submitted' || result.correct <= result.total);
export type TodayPractice = z.infer<typeof TodayPracticeSchema>;

const base = z.object({ requestId: id }).strict();
export const OpenAssessmentSchema = z.union([
  base.extend({ mode: z.literal('practice'), origins: z.array(hash).length(PracticeSetSize), practiceToken: hash, practiceDay: z.string().date().optional() }),
  base.extend({ mode: z.literal('check'), repeatPaperId: id.optional() }),
  base.extend({ mode: z.enum(['practice', 'exam']), syllabus: AssessmentSyllabusSchema, coverageToken: hash }),
  base.extend({ mode: z.enum(['practice', 'exam']), origins: z.array(hash).min(1).max(50) }),
]);
export type OpenAssessment = z.infer<typeof OpenAssessmentSchema>;

export const AnswerAssessmentSchema = z.object({
  revision: z.number().int().nonnegative(), answers: z.array(z.string().max(500)).min(1).max(50),
  assistance: AssessmentAssistanceSchema,
}).strict();
export type AnswerAssessment = z.infer<typeof AnswerAssessmentSchema>;
export const GradedAssessmentSchema = AnswerAssessmentSchema.extend({
  results: z.array(z.boolean()).min(1).max(50),
}).strict().refine(v => v.results.length === v.answers.length);

export const AssessmentListItemSchema = z.object({
  id, mode: AssessmentModeSchema, openedAt: z.string().datetime(), submittedAt: z.string().datetime().nullable(),
  count: z.number().int().min(1).max(50), revision: z.number().int().nonnegative(),
}).strict();
const studentItem = stem.extend({
  type: AssessmentKindSchema, options: options.nullable(), source: plain(180), externalId: plain(160),
  sourceKind: AssessmentProvenanceSchema.shape.kind, sourceRevision: z.number().int().positive(),
  versionId: hash, state: AssessmentStateSchema,
}).strict();
const review = z.object({
  evidence: storedEvidence.optional(), answer, variants: z.array(answer).min(1).max(9).optional(),
  explanation: plain(2000), correct: z.boolean(),
}).strict();
const paper = AssessmentListItemSchema.extend({
  language: TargetLanguageSchema, userId: z.string().min(1), items: z.array(studentItem).min(1).max(50),
  syllabus: AssessmentSyllabusSchema.nullable(),
  answers: AnswerAssessmentSchema.shape.answers, assistance: AssessmentAssistanceSchema, scorer: id,
}).strict();
export const AssessmentPaperSchema = z.discriminatedUnion('status', [
  paper.extend({ status: z.literal('open'), submittedAt: z.null() }),
  paper.extend({ status: z.literal('submitted'), submittedAt: z.string().datetime(), review: z.array(review),
    score: z.object({ earned: z.number().int().nonnegative(), possible: z.number().int().positive() }).strict() }),
]).refine(p => p.count === p.items.length && p.count === p.answers.length &&
  (p.status === 'open' || (p.count === p.review.length && p.score.earned <= p.score.possible)));
export type AssessmentPaper = z.infer<typeof AssessmentPaperSchema>;
export type AssessmentListItem = z.infer<typeof AssessmentListItemSchema>;
