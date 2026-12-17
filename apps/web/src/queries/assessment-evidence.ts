import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QuestionDecisionSchema, type EvidenceChange } from '@lexdistill/protocol';
import { assessmentKey, assessmentRequest, type AssessmentScope } from './assessment.js';

export function useChangeEvidence(scope: AssessmentScope, id: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (input: EvidenceChange) => {
      const raw = await assessmentRequest(scope, 'papers/' + encodeURIComponent(id) + '/evidence', input);
      const result = QuestionDecisionSchema.parse(raw);
      if (result.versionId !== input.versionId || result.requestId !== input.requestId ||
          result.state !== (input.action === 'dispute' ? 'excluded' : 'approved')) {
        throw new Error('调整回执不符，请重新核对。');
      }
      return result;
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: assessmentKey(scope) });
    },
  });
}
