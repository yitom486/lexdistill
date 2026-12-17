import { z } from 'zod';
import { StudyGoalSchema, studyGoalLanguage } from './profile.js';
import { AssessmentAssistanceSchema } from './assessment.js';
import { AssessmentModelRequestSchema } from './assessment-model.js';
import { matchesReadingFirst, ReadingBreakdownSchema, ReadingCheckSkill } from './reading-evidence.js';

const key = AssessmentModelRequestSchema.shape.requestId;
const digest = AssessmentModelRequestSchema.shape.token;
const short = z.string().trim().min(1).max(600);
const fact = z.enum(['round', 'first', 'repeat', 'assisted', 'unknown', 'familiar', 'delayedNew', 'delayedSame']);
const count = z.number().int().nonnegative();
export const ReadingCoachContextSchema = z.object({
  intent: z.literal('explain_after_submission'), language: z.literal('en'),
  skillId: z.literal(ReadingCheckSkill),
  goal: StudyGoalSchema.refine(g => !studyGoalLanguage(g) || studyGoalLanguage(g) === 'en'),
  assistance: AssessmentAssistanceSchema,
  evidence: z.array(z.object({ key: fact, correct: count, total: count.positive() }).strict()
    .refine(value => value.correct <= value.total)).min(1).max(8),
  breakdown: ReadingBreakdownSchema.nullable(),
}).strict().refine(context => {
  const first = context.evidence.find(e => e.key === 'first');
  return first ? context.breakdown !== null && matchesReadingFirst(context.breakdown, first) : context.breakdown === null;
});
export type ReadingCoachContext = z.infer<typeof ReadingCoachContextSchema>;
export const CoachPreviewRequestSchema = z.object({ paperId: key }).strict();
export const CoachPreviewSchema = z.object({
  userId: z.string().min(1), language: z.literal('en'), paperId: key, token: digest,
  expiresAt: z.string().datetime(), context: ReadingCoachContextSchema,
}).strict();
export const CoachRevokeSchema = z.object({ token: digest }).strict();
export const CoachRequestSchema = AssessmentModelRequestSchema.extend({ paperId: key });
export type CoachRequest = z.infer<typeof CoachRequestSchema>;
export const CoachAdviceSchema = z.object({
  evidenceKeys: z.array(fact).min(1).max(3).refine(keys => new Set(keys).size === keys.length),
  method: short, nextExercise: short,
}).strict();
export const CoachResultSchema = CoachAdviceSchema.extend({ requestId: key });
