import { useMutation } from '@tanstack/react-query';
import { generateId } from '@lexdistill/shared';
import {
  GeneratedQuestionReceiptSchema, MaterialPreviewSchema, ReadingMaterialSchema, readingExcerpts,
  type AssessmentModel, type GenerateQuestions, type ReadingMaterial,
} from '@lexdistill/protocol';
import { usesLocalReview } from '../../platform/local-review.js';
import { localAssessment } from '../../platform/assessment.js';
import { assessmentRequest, scoped, type AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';

export function useMaterialAnalysis(scope: AssessmentScope) {
  const preview = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: async (input: ReadingMaterial) => {
      const material = ReadingMaterialSchema.parse(input);
      const result = scoped(scope, MaterialPreviewSchema.parse(
        usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'preview', material })
          : await assessmentRequest(scope, 'material/preview', material)));
      if (JSON.stringify(result.material) !== JSON.stringify(material)) throw new Error('预览与原文不符，请重新读取。');
      return result;
    },
  });
  const { task, status, check, start } = useAssessmentTask(scope, 'generate', (data: unknown, input: Extract<GenerateQuestions, { material: ReadingMaterial }>) => {
    const receipt = GeneratedQuestionReceiptSchema.parse(data);
    if (receipt.versionIds.length !== readingExcerpts(input.material).length ||
        new Set(receipt.versionIds).size !== receipt.versionIds.length) {
      throw new Error('题量回执与预览不符，请核对待审核列表。');
    }
    return receipt;
  });
  const busy = preview.isPending || task.isPending || status.isPending;
  const blocked = busy || task.isSuccess || (task.isError && !['failed','cancelled'].includes(status.data?.status ?? ''));
  const reset = () => { preview.reset(); task.reset(); status.reset(); };
  const confirm = (model: AssessmentModel | null) => {
    if (blocked || !preview.isSuccess || !model) return;
    const { token, material } = preview.data;
    const request: GenerateQuestions = { requestId: generateId('material'), token, material, model, consent: true };
    start(request);
  };
  return { preview, task, status, check, busy, blocked, reset, confirm };
}
