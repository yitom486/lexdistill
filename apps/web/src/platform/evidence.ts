import { z } from 'zod';
import { PracticeHistorySchema, studyGoalLanguage, type ExamCommand, type ExamGoal, type TargetLanguageCode } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export async function localPracticeHistory(language: TargetLanguageCode, offset: number) {
  const page = z.object({ offset: z.literal(offset), data: PracticeHistorySchema }).safeParse(
    await invokeLocal('local_practice_history', { language, offset }));
  if (!page.success) throw new Error('练习记录页不完整，请重新读取。');
  const { data } = page.data;
  if (data.userId !== DEFAULT_USER_ID || data.language !== language ||
      data.entries.length !== Math.min(10, Math.max(0, data.observations - offset)) ||
      new Set(data.entries.map(e => e.ref)).size !== data.entries.length) {
    throw new Error('作答记录与当前档案或页码不符，请重新读取。');
  }
  return data;
}

export async function localExam(goal: ExamGoal, review?: { itemId: string; round: number }) {
  const raw = review
    ? await invokeLocal('local_exam_review', { goal, ...review })
    : await invokeLocal('local_exam_board', { goal });
  return examData(goal, raw);
}

export async function localSubmitExam(goal: ExamGoal, request: ExamCommand) {
  return examData(goal, await invokeLocal('local_submit_exam', { goal, request }));
}

function examData(goal: ExamGoal, raw: unknown) {
  const result = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.enum(['en','ja']), data: z.unknown(),
  }).safeParse(raw);
  if (!result.success || result.data.language !== studyGoalLanguage(goal) || result.data.data === undefined) {
    throw new Error('专项回执与当前档案不符，请重新读取。');
  }
  return result.data.data;
}
