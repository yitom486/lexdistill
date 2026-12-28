import { z } from 'zod';
import { TargetLanguageSchema } from './profile.js';
import { DailyWarmupSchema } from './daily-warmup.js';

export const DAILY_PLAN_STEP_KINDS = [
  'NEW_WORDS',
  'CARDS',
  'GRAMMAR',
  'READING',
  'QUIZ',
  'MISTAKES',
  'PRACTICE_PLAN',
  /** 字母门：五十音/谚文未过关时的跟读 drill 步（零基础专属） */
  'ALPHABET',
] as const;

const text = z.string().min(1);
const count = z.number().int().nonnegative().safe();
const step = z.object({
  id: text, title: text, summary: z.string(), kind: z.enum(DAILY_PLAN_STEP_KINDS),
  navigateTo: z.enum(['CARDS', 'QUIZ', 'READING', 'MISTAKES', 'PRACTICE_PLAN', 'KANA', 'HANGUL', 'TEXTBOOK', 'RADAR']),
  targetCount: count.optional(), currentCount: count, done: z.boolean(), progressText: text.optional(),
  skillId: text.optional(), skillName: text.optional(), courseUnitId: text.optional(),
});
export const DailyPlanReceiptSchema = z.object({
  userId: text, language: TargetLanguageSchema,
  id: text, createdAt: z.string().datetime({ offset: true }), planDate: z.string().date(),
  steps: z.array(step).min(1), completedCount: count, totalCount: count,
  warmup: DailyWarmupSchema,
  focus: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('conversation') }),
    z.object({ kind: z.literal('step'), stepId: text }),
  ]).optional(),
}).refine(({ steps, completedCount, totalCount, focus, warmup }) =>
  totalCount === steps.length && completedCount === steps.filter(s => s.done).length &&
  new Set(steps.map(s => s.id)).size === steps.length &&
  (focus?.kind !== 'step' || steps.some(s => s.id === focus.stepId && !s.done)) &&
  warmup.history.length * 2 <= warmup.minutes && (warmup.current === null) === (warmup.history.length * 2 === warmup.minutes)
).transform(({ focus, ...plan }) => ({ ...plan, ...(focus && { focus }) }));
