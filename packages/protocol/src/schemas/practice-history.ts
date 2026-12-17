import { z } from 'zod';
import { TargetLanguageSchema } from './profile.js';
import { AssessmentKindSchema, AssessmentProvenanceSchema, PracticeSetSize } from './assessment.js';

const count = z.number().int().nonnegative();
const id = z.string().regex(/^[a-f0-9]{64}$/);
const scope = z.object({
  source: z.enum(['reading', 'review', 'quiz', 'generated', 'exam', 'assessment', 'writing']),
  skillId: z.string().min(1).max(256),
  task: z.object({
    kind: AssessmentProvenanceSchema.shape.kind, type: AssessmentKindSchema,
    level: z.string().min(1).max(40).nullable(),
  }).strict().optional(),
}).strict();

const position = z.object({ paperId: z.string().min(1), ordinal: count }).strict();
export const PracticeEntrySchema = scope.extend({
  writing: z.object({
    score: z.number().int().min(0).max(100),
    modelId: z.string().trim().min(1).max(128),
    rubricVersion: z.literal('textbook-grade-v1'),
  }).strict().optional(),
  newMaterial: z.boolean().optional(),
  target: position.extend({ archived: z.boolean().optional(), versionId: id, originId: id, openedAt: z.string().datetime(), submittedAt: z.string().datetime() })
    .refine(t => Date.parse(t.openedAt) <= Date.parse(t.submittedAt)).optional(),
  ref: id, day: z.string().date(), round: z.number().int().positive().nullable(),
  seen: z.enum(['first-recorded', 'repeat', 'unknown']),
  assistance: z.enum(['unknown', 'declared-solo', 'assisted', 'feedback']),
  grading: z.enum(['key', 'model', 'self', 'unknown', 'ungraded', 'grading-failed']),
  correct: count.nullable(), total: count.positive(),
}).strict().refine(e => e.source === 'writing'
  ? !!e.writing && e.grading === 'model' && e.round === null && e.correct === null &&
    e.seen === 'unknown' && e.assistance === 'unknown' && e.total === 1
  : !e.writing)
  .refine(e => e.source === 'writing' || e.grading === 'self' || e.grading === 'ungraded' || e.grading === 'grading-failed'
  ? e.correct === null : e.correct !== null && e.correct <= e.total)
  .refine(e => e.source === 'assessment'
    ? e.task && e.target && e.newMaterial !== undefined && e.grading === 'key' && e.assistance !== 'feedback' &&
      e.total === 1 && e.seen !== 'unknown' && (!e.newMaterial || e.seen === 'first-recorded')
    : !e.task && !e.target && e.newMaterial === undefined);
export type PracticeEntry = z.infer<typeof PracticeEntrySchema>;

const results = z.object({ correct: count, total: count }).strict().refine(r => r.correct <= r.total);
export const PracticeScoreSchema = results;
export const PracticeStageStateSchema = z.enum(['unknown', 'collect', 'practice', 'retest', 'reproduced']);
export const PracticeStageSchema = z.object({
  state: PracticeStageStateSchema,
  recent: results, earlier: results.nullable(), example: position.nullable(), latestAt: z.string().datetime().nullable(),
}).strict().refine(s => (s.recent.total === 0) === (s.state === 'unknown') &&
  !!s.recent.total === !!s.example && !!s.recent.total === !!s.latestAt &&
  (s.state !== 'reproduced' || (!!s.earlier && s.earlier.total >= 3 && s.recent.total >= 3)));
export type PracticeStage = z.infer<typeof PracticeStageSchema>;

const followUp = z.object({
  missed: count, tested: count, corrected: count, lastMissAt: z.string().datetime().nullable(),
  next: position.extend({ originId: id, eligibleAt: z.string().datetime() }).strict().nullable(),
}).strict().refine(f => f.corrected <= f.tested && f.tested <= f.missed &&
  (f.tested > f.corrected) === !!f.lastMissAt && (f.missed > f.corrected) === !!f.next);
export type PracticeFollowUp = z.infer<typeof followUp>;

const transfer = z.object({
  anchor: position.extend({ submittedAt: z.string().datetime() }).strict(),
  eligibleAt: z.string().datetime(),
  state: z.enum(['collect', 'practice', 'met']),
  recent: results,
  example: position.nullable(),
}).strict().refine(t => Date.parse(t.eligibleAt) > Date.parse(t.anchor.submittedAt) &&
  !!t.example === (t.recent.total > 0) && (t.state === 'collect') === (t.recent.total < PracticeSetSize));
export type PracticeTransfer = z.infer<typeof transfer>;

export const PracticeGroupSchema = scope.extend({
  retention: results.optional(), stage: PracticeStageSchema.optional(), followUp: followUp.optional(), transfer: transfer.optional(),
  firstRecorded: results, repeated: results, uncertain: results,
  self: count, model: count, ungraded: count, failed: count,
  latestDay: z.string().date(),
  conditions: z.object({
    soloNew: results, soloKnown: results, assisted: results, unknown: results,
  }).strict().optional(),
}).strict().refine(g => {
  if (g.transfer && (!g.conditions || !g.conditions.soloKnown.correct || g.transfer.recent.total > g.conditions.soloNew.total)) return false;
  if ((g.source === 'assessment') !== !!g.stage || !!g.stage !== !!g.followUp || !!g.stage !== !!g.retention) return false;
  if (g.source === 'writing') return !g.task && !g.conditions && g.model > 0 &&
    !g.self && !g.ungraded && !g.failed && !g.firstRecorded.total && !g.repeated.total && !g.uncertain.total;
  if (g.source !== 'assessment') return !g.task && !g.conditions;
  if (!g.task || !g.conditions || g.self || g.model || g.ungraded || g.failed || g.uncertain.total) return false;
  if (!g.followUp || g.followUp.missed !== g.conditions.soloNew.total - g.conditions.soloNew.correct) return false;
  if (!g.retention || g.retention.total > g.conditions.soloNew.correct ||
    g.retention.total + g.followUp.tested > g.conditions.soloKnown.total ||
    g.retention.correct + g.followUp.corrected > g.conditions.soloKnown.correct) return false;
  const parts = Object.values(g.conditions);
  return parts.reduce((n, v) => n + v.total, 0) === g.firstRecorded.total + g.repeated.total &&
    parts.reduce((n, v) => n + v.correct, 0) === g.firstRecorded.correct + g.repeated.correct;
});
export type PracticeGroup = z.infer<typeof PracticeGroupSchema>;

export const PracticeHistorySchema = z.object({
  language: TargetLanguageSchema, userId: z.string().min(1),
  algorithmId: z.literal('practice-history'), algorithmVersion: z.literal('1.6.0'), inputVersion: id,
  observations: count, groups: z.array(PracticeGroupSchema), entries: z.array(PracticeEntrySchema).max(100),
}).strict();
export type PracticeHistory = z.infer<typeof PracticeHistorySchema>;
