import { z } from 'zod';
import {
  parseDesktopReadingTemplate, type DesktopReadingTemplate,
  ReadingPassageSetSchema, ReadingReceiptSchema, ReadingReviewSchema,
  type ReadingPassageSet, type SubmitReadingPractice, type SubmitReadingReview,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

type Language = ReadingPassageSet['language'];
const codes = { JA: 'ja', EN: 'en', KO: 'ko' } as const;
const userId = z.literal(DEFAULT_USER_ID);

export async function localGenerateReading(request:DesktopReadingTemplate) {
  const raw = await invokeLocal('local_generate_reading', { request });
  return parseDesktopReadingTemplate(raw, DEFAULT_USER_ID, request);
}

export async function localReadingSets(origin?: ReadingPassageSet['origin'], lang?: Language) {
  const language = lang ? codes[lang] : null;
  const raw = await invokeLocal('local_reading_sets', { language, origin: origin ?? null });
  const result = z.object({
    userId, language: z.literal(language), data: ReadingPassageSetSchema.array(),
  }).safeParse(raw);
  const sets = result.data?.data;
  if (!sets || new Set(sets.map(s => s.id)).size !== sets.length || sets.some(s =>
    !s.id || (lang && s.language !== lang) || (origin && s.origin !== origin) ||
    (s.lastAttempt && (s.lastAttempt.setId !== s.id || s.lastAttempt.answers.length !== s.questions.length)) ||
    (s.review && (s.review.setId !== s.id || !s.lastAttempt || s.review.round > s.lastAttempt.round ||
      !s.questions[s.review.index] || (s.review.result && (s.review.due ||
        s.review.result.correct !== (s.review.result.answer === s.review.question.correctAnswer))))))) {
    throw new Error('篇目与当前档案、语种或记录不符，请重新读取。');
  }
  return sets;
}

export async function localSubmitReading(set: ReadingPassageSet, request: SubmitReadingPractice) {
  if (set.id !== request.setId || set.questions.length !== request.answers.length) throw new Error('篇目已变化。');
  const language = codes[set.language];
  const raw = await invokeLocal('local_submit_reading', { language, request });
  const result = z.object({ userId, language: z.literal(language), data: ReadingReceiptSchema }).safeParse(raw);
  const saved = result.data?.data;
  if (!saved || saved.setId !== request.setId || saved.round !== request.round ||
      JSON.stringify(saved.answers) !== JSON.stringify(request.answers) ||
      saved.score !== set.questions.filter((q,i) => q.correctAnswer === request.answers[i]).length) {
    throw new Error('阅读成绩回执与本轮作答不符。');
  }
  return saved;
}

export async function localReviewReading(set: ReadingPassageSet, request: SubmitReadingReview) {
  const review = set.review;
  if (set.id !== request.setId || !review || review.round !== request.round) throw new Error('复测题目已变化。');
  const language = codes[set.language];
  const raw = await invokeLocal('local_review_reading', { language, request });
  const result = z.object({ userId, language: z.literal(language), data: ReadingReviewSchema }).safeParse(raw);
  const saved = result.data?.data;
  if (!saved?.result || saved.setId !== set.id || saved.round !== review.round || saved.day !== review.day ||
      saved.index !== review.index || saved.selected !== review.selected || saved.result.day <= review.day ||
      JSON.stringify(saved.question) !== JSON.stringify(review.question) || saved.result.answer !== request.answer ||
      saved.result.correct !== (request.answer === review.question.correctAnswer)) {
    throw new Error('复测回执与提交不一致。');
  }
  return saved;
}
