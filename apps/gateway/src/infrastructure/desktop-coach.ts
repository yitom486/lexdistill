import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BusinessError, type Result } from '@lexdistill/shared';
import type { CoachReader, StudyScope } from '../modules/library/persistence/coach-cloze.js';
import { canBlank, choicesSchema, target } from '../modules/library/study-exercise.js';
import { minimumSpacing, reviewCalendar } from '../modules/library/study-review.js';

type Query =
  | { kind: 'pending' }
  | { kind: 'history'; targetKey: string; materialKey: string }
  | { kind: 'outlook'; days: number[] }
  | { kind: 'used'; field: 'targets' | 'materials'; keys: string[] };
export type CoachRequest = StudyScope & { operation: 'coachRead'; query: Query };
type Read = <T>(request: CoachRequest, schema: z.ZodType<T, z.ZodTypeDef, unknown>) =>
  Promise<Result<T, BusinessError>>;

const count = z.number().int().safe().nonnegative();
const instant = z.string().datetime({ precision: 3 }).refine(s => Number.isFinite(Date.parse(s)));
const pending = z.object({
  id: count.positive(), quote: z.string().min(3).max(360), answer: z.string().min(1).max(80),
  choices: choicesSchema.nullable(),
}).strict().refine(r => canBlank(r.quote, r.answer) && (!r.choices || r.choices.includes(r.answer)));

const review = z.object({
  target: z.string().min(1).max(80), answeredAt: count, dueAt: instant,
  format: z.enum(['choice', 'cloze']),
  strategy: z.enum(['contrast', 'retry', 'recall', 'transfer', 'maintenance']),
  attempts: count.positive(), mismatches: count, spacedRecalls: count,
  effect: z.object({
    state: z.enum(['unverified', 'first_match', 'repeated', 'missed', 'slipped', 'stalled', 'recovered']),
    tested: count, matched: count,
  }).strict(),
}).strict().refine(r => r.mismatches <= r.attempts && r.effect.tested < r.attempts &&
  r.spacedRecalls === r.effect.matched && r.effect.matched <= r.effect.tested &&
  (r.effect.state === 'unverified') === (r.effect.tested === 0) &&
  (r.format === 'choice') === (r.strategy === 'contrast' || r.strategy === 'retry') &&
  Date.parse(r.dueAt) >= r.answeredAt + minimumSpacing);

const evaluation = z.object({
  targets: count.positive(), tested: count, matched: count, unverified: count, first_match: count,
  repeated: count, missed: count, slipped: count, stalled: count, recovered: count,
}).strict().refine(({ targets, tested, matched, ...states }) =>
  matched <= tested && Object.values(states).reduce((sum, n) => sum + n, 0) === targets);

function outlook(days: number[]) {
  const report = z.object({
    kind: z.literal('assisted'), asOf: instant, through: instant, evaluation,
    dueCount: count, due: review.array().max(3), upcomingCount: count, upcoming: review.array().max(5),
    upcomingByDay: z.object({ start: count, count: count.positive() }).strict().array().max(days.length),
    laterCount: count, nextLaterAt: instant.nullable(),
  }).strict().refine(r => {
    const now = Date.parse(r.asOf), end = Date.parse(r.through);
    return end - now === 7 * minimumSpacing && now >= days[0]! && end < days.at(-1)! &&
      r.evaluation.targets === r.dueCount + r.upcomingCount + r.laterCount &&
      r.due.length === Math.min(3, r.dueCount) && r.due.every(row => Date.parse(row.dueAt) <= now) &&
      r.upcoming.length === Math.min(5, r.upcomingCount) &&
      r.upcoming.every(row => Date.parse(row.dueAt) > now && Date.parse(row.dueAt) <= end) &&
      r.upcomingByDay.reduce((total, row) => total + row.count, 0) === r.upcomingCount &&
      r.upcomingByDay.every(({ start }, i, rows) => days.includes(start) && start <= end &&
        (!i || rows[i - 1]!.start < start)) &&
      (r.nextLaterAt === null ? r.laterCount === 0 : r.laterCount > 0 && Date.parse(r.nextLaterAt) > end);
  });
  return z.union([z.object({ pending: z.literal(true) }).strict(), report]).nullable();
}

export function createCoachReader(read: Read): CoachReader {
  async function fetch<T>(scope: StudyScope, query: Query, value: z.ZodType<T, z.ZodTypeDef, unknown>) {
    const { userId, language, threadId } = scope;
    const result = await read({ operation: 'coachRead', userId, language, threadId, query }, z.object({
      language: z.literal(language), threadId: z.literal(threadId),
      query: z.unknown().refine(actual => isDeepStrictEqual(actual, query)), value,
    }).strict());
    if (!result.ok || result.value.value === undefined) throw new BusinessError('E_COACH_READ', '无法核对当前会话的练习记录，请重试。', 'DATABASE');
    return result.value.value;
  }
  return {
    pending: scope => fetch(scope, { kind: 'pending' }, pending.nullable()),
    history(scope, targetKey, materialKey) {
      const last = review.refine(r => target(r.target) === targetKey).nullable();
      return fetch(scope, { kind: 'history', targetKey, materialKey },
        z.object({ last, seen: z.boolean(), asOf: count }).strict());
    },
    async outlook(scope) {
      const today = new Date();
      const days = Array.from({ length: 10 }, (_, i) =>
        new Date(today.getFullYear(), today.getMonth(), today.getDate() + i).getTime());
      const report = await fetch(scope, { kind: 'outlook', days }, outlook(days));
      if (!report || 'pending' in report) return report;
      const calendar = reviewCalendar();
      return { ...report, timeZone: calendar.resolvedOptions().timeZone,
        upcomingByDay: report.upcomingByDay.map(({ start, count }) => ({ day: calendar.format(start), count })) };
    },
    async used(scope, field, keys, current) {
      // Leave room for the thread and envelope in the 8 KiB desktop frame.
      const flags: boolean[] = [];
      while (flags.length < keys.length) {
        if (!current()) throw new BusinessError('E_CLOZE_SCOPE', '本轮选句已结束。', 'LEARNER_STATE');
        const batch: string[] = [];
        let bytes = 0;
        for (let i = flags.length; i < keys.length && batch.length < 64; i++) {
          const key = keys[i]!;
          bytes += Buffer.byteLength(JSON.stringify(key)) + 1;
          if (bytes > 4608 && batch.length) break;
          batch.push(key);
        }
        flags.push(...await fetch(scope, { kind: 'used', field, keys: batch }, z.boolean().array().length(batch.length)));
      }
      return flags;
    },
  };
}
