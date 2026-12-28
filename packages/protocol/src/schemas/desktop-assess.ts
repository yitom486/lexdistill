import { z } from 'zod';
import { TargetLanguageSchema } from './profile.js';

const required = z.string().refine((value) => !!value.trim());
export const DesktopAssessmentItemsSchema = z
  .array(
    z
      .object({
        itemId: required,
        prompt: required,
        language: TargetLanguageSchema.default('ja'),
        standardAnswer: required,
        userSubmission: z
          .string()
          .max(10_000)
          .refine((value) => !!value.trim()),
      })
      .transform(({ itemId, language, standardAnswer, userSubmission }) => ({
        itemId,
        language,
        standardAnswer,
        userSubmission,
      }))
  )
  .min(1)
  .refine((items) => new Set(items.map((i) => i.itemId)).size === items.length);
export type DesktopAssessmentItems = z.infer<typeof DesktopAssessmentItemsSchema>;

const count = z.number().int().nonnegative().safe();
const grade = z
  .object({
    score: count.max(100),
    accuracyRate: z.number().min(0).max(1),
    isCorrect: z.boolean(),
    mistakeDetected: z.boolean(),
    grammarFeedback: z.string().min(1),
    nativeNuanceAdvice: z.string().min(1),
    refinementSuggestion: z.string().min(1),
    negativeTransferTag: z.string().min(1).optional(),
    source: z.literal('rule'),
  })
  .strict()
  .refine(
    (g) =>
      g.accuracyRate === g.score / 100 && g.isCorrect === g.score >= 80 && g.mistakeDetected !== g.isCorrect
  );
const result = z
  .object({
    results: z.array(z.object({ itemId: z.string(), grading: grade }).strict()),
    summary: z
      .object({
        total: count,
        correct: count,
        averageScore: count.max(100),
        commonIssues: z.string().array(),
      })
      .strict(),
  })
  .strict();

export function parseDesktopAssessment(raw: unknown, userId: string, items: DesktopAssessmentItems) {
  const parsed = z
    .object({
      operation: z.literal('studyAssess'),
      userId: z.literal(userId),
      languages: TargetLanguageSchema.array().length(items.length),
      data: result,
    })
    .strict()
    .safeParse(raw);
  if (!parsed.success || !items.length) return;
  const { languages, data } = parsed.data;
  const { results, summary } = data;
  const issues = [
    ...new Set(results.flatMap(({ grading: g }) => (g.negativeTransferTag ? [g.negativeTransferTag] : []))),
  ];
  if (
    results.length !== items.length ||
    summary.total !== items.length ||
    results.some(
      ({ itemId, grading }, i) =>
        itemId !== items[i]?.itemId ||
        languages[i] !== items[i]?.language ||
        grading.refinementSuggestion !== items[i]?.standardAnswer.trim()
    ) ||
    summary.correct !== results.filter((r) => r.grading.isCorrect).length ||
    summary.averageScore !==
      Math.round(results.reduce((sum, r) => sum + r.grading.score, 0) / items.length) ||
    issues.length !== summary.commonIssues.length ||
    issues.some((tag, i) => tag !== summary.commonIssues[i])
  )
    return;
  return data;
}
