import { z } from 'zod';
import { StudyGoalSchema, TargetLanguageSchema } from './profile.js';

export const WarmupMinutesSchema = z.union([z.literal(2), z.literal(4), z.literal(6)]);
export const WarmupItemSchema = z.object({
  id: z.string().min(1), kind: z.enum(['conversation', 'reading']),
  prompt: z.string().min(1), choices: z.tuple([z.string(), z.string()]),
});
export const WarmupReviewSchema = WarmupItemSchema.extend({
  choice: z.union([z.literal(0), z.literal(1)]), correct: z.boolean(), feedback: z.string().min(1),
  answeredAt: z.string().datetime(),
});
export const DailyWarmupSchema = z.object({
  goal: StudyGoalSchema, conversation: z.boolean(), minutes: WarmupMinutesSchema,
  revision: z.number().int().nonnegative(), paused: z.boolean(),
  // A resumed session keeps its original question even before the first answer.
  resumed: z.boolean().optional(),
  history: z.array(WarmupReviewSchema).max(3), current: WarmupItemSchema.nullable(),
});
export type DailyWarmup = z.infer<typeof DailyWarmupSchema>;

export const WarmupCommandSchema = z.object({
  planId: z.string().min(1), language: TargetLanguageSchema, date: z.string().date(),
  revision: z.number().int().nonnegative(),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('answer'), itemId: z.string().min(1), choice: z.union([z.literal(0), z.literal(1)]) }).strict(),
    z.object({ type: z.literal('duration'), minutes: WarmupMinutesSchema }).strict(),
    z.object({ type: z.literal('replace') }).strict(),
    z.object({ type: z.literal('pause') }).strict(),
    z.object({ type: z.literal('resume') }).strict(),
  ]),
}).strict();
export type WarmupCommand = z.infer<typeof WarmupCommandSchema>;
