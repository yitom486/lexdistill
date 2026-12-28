import { DesktopAssessmentItemsSchema, parseDesktopAssessment } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export async function localAssessment(questions: unknown) {
  const input = DesktopAssessmentItemsSchema.safeParse(questions);
  if (!input.success) throw new Error('请检查题目编号、原题、参考答案和作答。');
  const raw = await invokeLocal('local_assess_practice', { items: input.data });
  const report = parseDesktopAssessment(raw, DEFAULT_USER_ID, input.data);
  if (!report) throw new Error('无法核对本机评测结果，请重试。');
  return report;
}
