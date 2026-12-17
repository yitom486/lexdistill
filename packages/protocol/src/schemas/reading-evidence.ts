import { z } from 'zod';

export const ReadingCheckSkill = 'en.reading.contradiction_vs_missing';
const count = z.number().int().nonnegative();
const prob = z.number().finite().min(0).max(1);
const day = z.string().date();
const bucket = z.object({ correct: count, total: count }).strict().refine(b => b.correct <= b.total);
const hash = z.string().regex(/^[a-f0-9]{64}$/);

export const ReadingBreakdownSchema = z.object({
  supported: bucket, contradicted: bucket, missing: bucket,
  missingAsFalse: count.nullable(), falseAsMissing: count.nullable(),
}).strict().refine(b => {
  const valid = (value: number | null, group: z.infer<typeof bucket>) =>
    group.total === 0 ? value === null : value !== null && value <= group.total - group.correct;
  return valid(b.missingAsFalse, b.missing) && valid(b.falseAsMissing, b.contradicted);
});
export type ReadingBreakdown = z.infer<typeof ReadingBreakdownSchema>;
export function matchesReadingFirst(b: ReadingBreakdown, first: z.infer<typeof bucket>) {
  const groups = [b.supported, b.contradicted, b.missing];
  return groups.reduce((n, g) => n + g.total, 0) === first.total &&
    groups.reduce((n, g) => n + g.correct, 0) === first.correct;
}

export const ReadingMeasureSchema = z.object({
  algorithmId: z.literal('reading-evidence'), algorithmVersion: z.literal('1.1.0'),
  skillId: z.literal(ReadingCheckSkill),
  first: bucket, repeat: bucket, assisted: bucket, unknown: bucket, familiar: bucket,
  delayedSame: bucket, delayedNew: bucket, excluded: count,
  materials: count, days: count, latestDay: day.nullable(),
  breakdown: ReadingBreakdownSchema,
  estimate: z.object({ mean: prob, low: prob, high: prob, mass: z.literal(0.9) }).strict().nullable(),
  nextCheckAt: z.string().datetime().nullable(),
  refs: z.array(z.object({
    ref: hash, paperId: z.string().min(1), ordinal: count, day, correct: z.boolean(),
    group: z.enum(['first','repeat','assisted','unknown','familiar']), delayed: z.boolean(),
  }).strict()).max(18),
}).strict();
export type ReadingMeasure = z.infer<typeof ReadingMeasureSchema>;

const comparisonGroups = z.object({ first: bucket, repeat: bucket }).strict();
export const ReadingProfileSchema = ReadingMeasureSchema.extend({
  userId: z.string().min(1), language: z.literal('en'), inputVersion: hash,
  comparison: z.object({ generatedAt: z.string().datetime(), eligibleAt: z.string().datetime(),
    before: comparisonGroups, after: comparisonGroups }).strict().nullable(),
  remaining: count, openPaperId: z.string().min(1).nullable(), recommendation: z.enum([
    'resume', 'start', 'verify', 'fresh', 'wait', 'exhausted',
  ]),
}).strict().refine(p => matchesReadingFirst(p.breakdown, p.first));
export type ReadingProfile = z.infer<typeof ReadingProfileSchema>;
