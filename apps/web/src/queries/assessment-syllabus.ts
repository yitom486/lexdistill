import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PendingQuestionsSchema, QuestionDecisionSchema, SyllabusCoverageSchema,
  type AssessmentSyllabus, type ReviewQuestion } from '@lexdistill/protocol';
import { assessmentKey, assessmentRequest, scoped, type AssessmentScope } from './assessment.js';

const local = { networkMode: 'always', retry: false } as const;

export function useSyllabus(scope: AssessmentScope) {
  const client = useQueryClient();
  const coverage = useMutation({
    ...local,
    mutationFn: async (input: AssessmentSyllabus) => {
      const data = scoped(scope, SyllabusCoverageSchema.parse(await assessmentRequest(scope, 'coverage', input)));
      if (data.rows.length !== input.rows.length || data.rows.some((row, i) => {
        const source = input.rows[i]!;
        return row.count !== source.count || row.points !== source.points || row.skillId !== source.skillId ||
          row.level !== source.level || row.type !== source.type;
      })) throw new Error('覆盖回执与大纲不一致。');
      return data;
    },
  });
  const pending = useQuery({
    ...local, gcTime: 0, queryKey: [...assessmentKey(scope), 'pending'],
    queryFn: async ({ signal }) => scoped(scope, PendingQuestionsSchema.parse(
      await assessmentRequest(scope, 'pending', undefined, signal))),
  });
  const review = useMutation({
    ...local, mutationFn: async (input: ReviewQuestion) => {
      const result = QuestionDecisionSchema.parse(await assessmentRequest(scope, 'review', input));
      if (result.requestId !== input.requestId || result.versionId !== input.versionId ||
        result.state !== (input.action === 'approve' ? 'approved' : 'excluded')) throw new Error('审核回执不符，请核对题库。');
      return result;
    },
    onSettled: async () => {
      await Promise.all(['library','pending'].map(key => client.invalidateQueries({ queryKey: [...assessmentKey(scope), key] })));
    },
  });
  return { coverage, pending, review };
}
