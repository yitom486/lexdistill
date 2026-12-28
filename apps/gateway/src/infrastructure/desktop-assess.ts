import { BusinessError, err, ok } from '@lexdistill/shared';
import {
  DesktopAssessmentItemsSchema,
  parseDesktopAssessment,
  type DesktopAssessmentItems,
} from '@lexdistill/protocol';
import type { LearningAssessInput } from '../modules/practice/tools/learning-assess-tool.js';

export type AssessmentRequest = {
  operation: 'studyAssess';
  userId: string;
  items: DesktopAssessmentItems;
};

export function createDesktopAssessment(send: (request: AssessmentRequest) => Promise<unknown>) {
  return async (userId: string, input: LearningAssessInput) => {
    const batch = input.action === 'grade_batch';
    const items = DesktopAssessmentItemsSchema.safeParse(
      batch ? input.items : [{ ...input, itemId: 'single' }]
    );
    if (!items.success)
      return err(
        new BusinessError('E_INVALID_INPUT', '请检查题目编号、原题、参考答案和作答。', 'VALIDATION')
      );
    const raw = await send({ operation: 'studyAssess', userId, items: items.data });
    const report = parseDesktopAssessment(raw, userId, items.data);
    if (!report) return err(new BusinessError('E_ASSESS_READ', '无法核对本机评测结果，请重试。', 'DATABASE'));
    return ok(batch ? report : report.results[0]!.grading);
  };
}
