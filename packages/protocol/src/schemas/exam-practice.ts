import { z } from 'zod';

export const ExamGoalSchema = z.enum(['IELTS', 'JLPT_N2']);
export type ExamGoal = z.infer<typeof ExamGoalSchema>;
export const ExamItemIdSchema = z.string().regex(/^[a-z0-9-]{1,80}$/);
const phrase = z.string().trim().min(1);
const round = z.number().int().positive().max(1_000_000);
const index = z.number().int().min(0).max(3);
const base = z.object({
  id: ExamItemIdSchema, goal: ExamGoalSchema, title: phrase, skillFocus: phrase, prompt: phrase,
});
export const ExamItemSchema = z.discriminatedUnion('kind', [
  base.extend({
    kind: z.literal('objective'), skill: z.enum(['reading', 'vocabulary', 'grammar', 'listening']),
    options: z.array(phrase).min(3).max(4), script: phrase.optional(),
  }).strict(),
  base.extend({
    kind: z.literal('reflective'), skill: z.enum(['writing', 'speaking']), criteria: z.array(phrase).length(4),
  }).strict(),
]);
export type ExamItem = z.infer<typeof ExamItemSchema>;

export const ExamCommandSchema = z.object({
  itemId: ExamItemIdSchema, round,
  response: z.discriminatedUnion('type', [
    z.object({ type: z.literal('choice'), index }).strict(),
    z.object({ type: z.literal('reflection'), text: phrase.max(6000), criterion: index, improvement: phrase.max(400) }).strict(),
  ]),
}).strict();
export type ExamCommand = z.infer<typeof ExamCommandSchema>;

export const ExamReceiptSchema = z.object({
  item: ExamItemSchema, round, response: ExamCommandSchema.shape.response, answeredAt: z.string().datetime(),
  result: z.discriminatedUnion('type', [
    z.object({ type: z.literal('key'), answerIndex: index, correct: z.boolean(), basis: phrase }).strict(),
    z.object({ type: z.literal('self'), basis: phrase }).strict(),
  ]),
}).strict().refine(({ item, response, result }) => {
  if (item.kind === 'objective') {
    return response.type === 'choice' && result.type === 'key' && response.index < item.options.length &&
      result.answerIndex < item.options.length && result.correct === (response.index === result.answerIndex);
  }
  return response.type === 'reflection' && result.type === 'self' && result.basis === item.criteria[response.criterion];
});
export type ExamReceipt = z.infer<typeof ExamReceiptSchema>;

export const ExamBoardSchema = z.object({
  goal: ExamGoalSchema, target: z.number().finite().nonnegative().nullable(),
  items: z.array(ExamItemSchema).nonempty(), latest: z.array(ExamReceiptSchema),
}).strict().refine(({ goal, items, latest }) => {
  const ids = new Set(items.map(item => item.id));
  return items.every(item => item.goal === goal && (item.kind !== 'objective' ||
    (item.skill === 'listening') === Boolean(item.script))) && ids.size === items.length &&
    new Set(latest.map(entry => entry.item.id)).size === latest.length && latest.every(r => r.item.goal === goal);
});
export type ExamBoard = z.infer<typeof ExamBoardSchema>;
