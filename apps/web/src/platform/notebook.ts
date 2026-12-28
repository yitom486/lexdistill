import { z } from 'zod';
import { GeneratedQuestionSchema, ObjectiveAnswerInputSchema, ObjectiveAnswerResultSchema, type ObjectiveAnswerInput } from '@lexdistill/protocol';
import type { TrackLanguage } from '../learning/learning-shell.js';
import type { QuizQuestionItem } from '../models/learning.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

const id = z.string().min(1);
const text = z.string();
const count = z.number().int().nonnegative();
const progress = z.object({
  recordedAt: id, retryCount: count, consecutiveCorrect: count, isResolved: z.boolean(),
});
const mistake = progress.extend({
  id, categoryTag: text, prompt: text, sentence: text, userWrongAnswer: text,
  correctAnswer: id, testedSkillId: text, reviewNote: text,
});
const question = z.object({
  id, type: z.enum(['CHOICE','FILL_BLANK','REORDER','MULTIPLE_CHOICE','FILL_IN_BLANK','SENTENCE_REORDER']),
  category: text, prompt: text, content: text, correctAnswer: id, explanation: text, testedSkill: text,
  options: z.array(z.union([text, z.object({ key: id, text, note: text.optional() })])).optional(),
  chunks: z.array(text).optional(), reading: GeneratedQuestionSchema.shape.reading,
});
const receipt = progress.extend({ mistakeId: id, isCorrect: z.boolean() });

async function read<T>(command: string, language: TrackLanguage, data: z.ZodType<T>, args = {}) {
  const result = z.object({ userId: z.literal(DEFAULT_USER_ID), language: z.literal(language), data })
    .safeParse(await invokeLocal(command, { language, ...args }));
  if (!result.success || result.data.data === undefined) throw new Error('本地练习回执不完整或与当前档案不符，请重新读取。');
  return result.data.data;
}

function distinct(rows: { id: string }[]) {
  return rows.length === new Set(rows.map(row => row.id)).size;
}
export function localMistakes(language: TrackLanguage) {
  return read('local_mistakes', language, z.array(mistake).refine(distinct));
}

export interface RetrySnapshot {
  recordedAt: string;
  retryCount: number;
  answer: string;
}

export async function retryMistake(language: TrackLanguage, mistakeId: string, snapshot?: RetrySnapshot) {
  if (!snapshot) throw new Error('错题已变化，请退出冲刺后重新开始。');
  const result = await read('local_retry_mistake', language, receipt, { retry: { mistakeId, ...snapshot } });
  if (result.mistakeId !== mistakeId || result.recordedAt !== snapshot.recordedAt ||
      result.retryCount !== snapshot.retryCount + 1 || result.isCorrect !== (result.consecutiveCorrect > 0) ||
      result.isResolved !== (result.consecutiveCorrect >= 2)) {
    throw new Error('订正回执与本题不符，请退出冲刺后重新读取。');
  }
  return result;
}

export function localQuestions(language: TrackLanguage) {
  return read('local_questions', language, z.array(question).max(50).refine(distinct));
}

export async function submitLocalQuizAnswer(input: ObjectiveAnswerInput) {
  const parsed = ObjectiveAnswerInputSchema.safeParse(input);
  if (!parsed.success) throw new Error('请检查题目和答案后重新提交。');
  const { language, ...request } = parsed.data;
  const result = await read('local_submit_quiz_answer', language, ObjectiveAnswerResultSchema, { request });
  if (result.questionId !== request.questionId || result.submissionId !== request.submissionId ||
      !result.correctAnswer.trim() || result.score !== Number(result.isCorrect)) {
    throw new Error('作答回执与本题不符，请保留原答案重试。');
  }
  return result;
}

export async function saveQuestions(language: TrackLanguage, questions: QuizQuestionItem[]) {
  const saved = await read('local_save_questions', language, z.array(id), { questions });
  if (!saved.length || saved.length !== questions.length || saved.some((value,i) => value !== questions[i]?.id)) {
    throw new Error('保存回执与当前题目不符，请重新读取。');
  }
}
