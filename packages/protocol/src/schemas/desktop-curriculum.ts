import { z } from 'zod';
import { HangulItemSchema, HangulPracticeInputSchema } from './hangul.js';
import { KanaItemSchema, KanaPracticeInputSchema } from './kana.js';
import { LearnerLevelSchema, TargetLanguageSchema, type TargetLanguageCode } from './profile.js';

const id = z.string().trim().min(1);
const time = z.string().datetime({ offset: true });
const owner = id;
const lesson = z
  .object({
    skillId: id,
    language: TargetLanguageSchema,
    minLevel: LearnerLevelSchema,
    title: id,
    summary: z.string(),
    sortOrder: z.number().int(),
    pitfall: z.string(),
    sections: z.array(z.object({ heading: z.string(), body: z.array(z.string()) })),
    examples: z.array(z.object({ ja: z.string(), reading: z.string(), zh: z.string() })),
    completed: z.boolean(),
    completedAt: time.optional(),
  })
  .refine((row) => row.completed === !!row.completedAt);
const list = z.object({ userId: owner, language: TargetLanguageSchema, data: z.array(lesson) });
const receipt = z.object({
  userId: owner,
  language: TargetLanguageSchema,
  data: z.object({ skillId: id, completedAt: time }),
});

export function parseDesktopLessons(raw: unknown, userId: string, language: TargetLanguageCode) {
  const result = list.safeParse(raw);
  if (
    !result.success ||
    result.data.userId !== userId ||
    result.data.language !== language ||
    result.data.data.some((row) => row.language !== language) ||
    new Set(result.data.data.map((row) => row.skillId)).size !== result.data.data.length
  ) {
    throw new Error('讲义回执与当前档案或语种不符，请重新读取。');
  }
  return result.data.data;
}

export function parseDesktopCompletion(
  raw: unknown,
  userId: string,
  language: TargetLanguageCode,
  skillId: string
) {
  const result = receipt.safeParse(raw);
  if (
    !result.success ||
    result.data.userId !== userId ||
    result.data.language !== language ||
    result.data.data.skillId !== skillId
  ) {
    throw new Error('打卡回执与当前讲义不符，请重新读取。');
  }
  return result.data.data;
}

// A damaged optional guide must not hide the character itself.
const kana = KanaItemSchema.extend({
  id,
  type: KanaItemSchema.shape.type.catch('SEION'),
  learningGuide: KanaItemSchema.shape.learningGuide.catch(undefined),
});
const hangul = HangulItemSchema.extend({ id, type: HangulItemSchema.shape.type.catch('CONSONANT') });
function unique(rows: { id: string }[]) {
  return new Set(rows.map((row) => row.id)).size === rows.length;
}
export function parseDesktopKana(raw: unknown, kind?: string) {
  const result = z.array(kana).refine(unique).safeParse(raw);
  if (!result.success || (kind && result.data.some((row) => row.type !== kind)))
    throw new Error('本机假名表数据异常。');
  return result.data;
}

export function parseDesktopHangul(raw: unknown, kind?: string) {
  const result = z.array(hangul).refine(unique).safeParse(raw);
  if (!result.success || (kind && result.data.some((row) => row.type !== kind)))
    throw new Error('本机韩文字母表数据异常。');
  return result.data;
}

const scope = z.object({
  types: z.array(id).max(5),
  kanaIds: z.array(id).max(104).optional(),
  scriptType: z.enum(['HIRAGANA', 'KATAKANA', 'ROMAJI']),
  limit: z.number().int().nonnegative(),
});
const queue = z.object({ userId: owner, request: scope, items: z.array(kana).refine(unique) });

export type DesktopKanaScope = z.input<typeof scope>;
export function parseDesktopKanaQueue(raw: unknown, userId: string, request: DesktopKanaScope) {
  const result = queue.safeParse(raw);
  if (result.success && result.data.userId === userId) {
    const { request: returned, items } = result.data;
    if (
      returned.limit === request.limit &&
      returned.scriptType === request.scriptType &&
      JSON.stringify(returned.types) === JSON.stringify(request.types) &&
      JSON.stringify(returned.kanaIds) === JSON.stringify(request.kanaIds) &&
      (!request.limit || items.length <= Math.min(request.limit, 104)) &&
      items.every(
        (k) =>
          (!request.types.length || request.types.includes(k.type)) &&
          (!request.kanaIds || request.kanaIds.includes(k.id))
      )
    )
      return items;
  }
  throw new Error('假名队列回执与当前档案或练习范围不符，请重试。');
}

const text = z.string().min(1);
const answer = z.object({
  requestId: text,
  itemId: text,
  isCorrect: z.boolean(),
  scriptType: z.union([
    KanaPracticeInputSchema.shape.scriptType.removeDefault(),
    HangulPracticeInputSchema.shape.scriptType.removeDefault(),
  ]),
});
const drillReceipt = z.object({
  userId: id,
  language: z.enum(['ja', 'ko']),
  answer,
  success: z.literal(true),
  proficiency: z.number().min(0.05).max(1),
});

export type DesktopDrill = z.infer<typeof answer>;
export function parseDesktopDrill(raw: unknown, userId: string, language: 'ja' | 'ko', input: DesktopDrill) {
  const parsed = drillReceipt.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.userId !== userId ||
    parsed.data.language !== language ||
    parsed.data.answer.requestId !== input.requestId ||
    parsed.data.answer.itemId !== input.itemId ||
    parsed.data.answer.scriptType !== input.scriptType ||
    parsed.data.answer.isCorrect !== input.isCorrect
  ) {
    throw new Error('成绩回执与本题不符，请重试保存。');
  }
  return parsed.data;
}

const word = z.object({
  id: text,
  entryId: text,
  audioText: text,
  meanings: z.array(text).min(1).max(3),
  sourceLabel: z.string(),
});
const kanaWord = word.extend({ kana: text, headword: text }).refine((w) => w.kana === w.audioText);
const hangulWord = word.extend({ korean: text }).refine((w) => w.korean === w.audioText);

function drillWords<T extends z.ZodType<z.infer<typeof word>>>(
  schema: T,
  raw: unknown,
  userId: string,
  language: 'ja' | 'ko',
  count: number
) {
  const parsed = z
    .object({
      userId: id,
      language: z.literal(language),
      items: z
        .array(schema)
        .min(1)
        .max(Math.min(20, Math.max(1, count))),
    })
    .safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.userId !== userId ||
    new Set(parsed.data.items.map((w) => w.entryId)).size !== parsed.data.items.length ||
    new Set(parsed.data.items.map((w) => w.id)).size !== parsed.data.items.length
  ) {
    throw new Error('本机词典选词回执不完整，请重试。');
  }
  return parsed.data.items;
}

export const parseDesktopKanaWords = (raw: unknown, userId: string, count: number) =>
  drillWords(kanaWord, raw, userId, 'ja', count);
export const parseDesktopHangulWords = (raw: unknown, userId: string, count: number) =>
  drillWords(hangulWord, raw, userId, 'ko', count);
