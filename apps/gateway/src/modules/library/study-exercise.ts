import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';

export const target = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const letters = 'ABCD';
const option = z.string().trim().min(1).max(80).refine(value =>
  !/[\r\n\u2028\u2029]/u.test(value) && !/^[a-d]$/u.test(target(value)) && /[\p{L}\p{N}]/u.test(value));
export const distractorsSchema = z.array(option).min(2).max(3);
export const choicesSchema = z.array(option).min(3).max(4).refine(
  values => new Set(values.map(target)).size === values.length);

export function makeChoices(answer: string, distractors?: string[]) {
  const parsed = choicesSchema.safeParse([answer, ...(distractors ?? [])]);
  if (!parsed.success) throw new BusinessError('E_CHOICE', '请给出两个或三个不同于原文答案的干扰项，选项不能与字母编号冲突。', 'VALIDATION');
  const options = parsed.data;
  for (let i = options.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [options[i], options[j]] = [options[j]!, options[i]!];
  }
  return options;
}

export function canBlank(quote: string, answer: string) {
  const index = quote.indexOf(answer);
  const remaining = quote.replace(answer, '');
  return index >= 0 && quote.indexOf(answer, index + 1) < 0 && /[\p{L}\p{N}]/u.test(answer) &&
    /[\p{L}\p{N}]/u.test(remaining) && !target(remaining).includes(target(answer));
}

export interface Exercise { quote: string; answer: string; choices: string[] | null }
export const masked = (item: Exercise) => item.quote.replace(item.answer, '____');

export function questionText(item: Exercise) {
  const options = item.choices?.map((text, i) => letters[i] + '. ' + text);
  return options ? [masked(item), ...options].join('\n\n') : masked(item);
}

export function selectedText(item: Exercise, response: string) {
  const code = target(response).toUpperCase();
  if (!item.choices || !/^[A-D]$/u.test(code)) return response;
  const text = item.choices[letters.indexOf(code)];
  if (!text) throw new BusinessError('E_CHOICE', '请选择题目中实际存在的选项。', 'VALIDATION');
  return text;
}

// Preserve source spelling and punctuation. Never infer a sentence if the
// focus appears in multiple sentences or falls outside the bounded excerpt.
export function newsSentence(language: string, excerpt: string, focus: string) {
  const sentences = new Intl.Segmenter(language, { granularity: 'sentence' }).segment(excerpt);
  let match: string | undefined;
  for (const { segment } of sentences) {
    if (!segment.includes(focus)) continue;
    if (match) return undefined;
    match = segment.trim();
  }
  return match && match.length >= 3 && match.length <= 360 ? match : undefined;
}
