import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PendingQuestionsSchema, QuestionDecisionSchema, SyllabusCoverageSchema,
  type AssessmentSyllabus, type ReviewQuestion } from '@lexdistill/protocol';
import { usesLocalReview } from '../platform/local-review.js';
import { localAssessment, writeAssessment } from '../platform/assessment.js';
import { assessmentKey, assessmentRequest, scoped, type AssessmentScope } from './assessment.js';

const local = { networkMode: 'always', retry: false } as const;

export function useSyllabus(scope: AssessmentScope, includePending = true) {
  const client = useQueryClient();
  const coverage = useMutation({
    ...local,
    mutationFn: async (input: AssessmentSyllabus) => {
      const data = scoped(scope, SyllabusCoverageSchema.parse(
        usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'coverage', syllabus: input })
          : await assessmentRequest(scope, 'coverage', input)));
      if (data.rows.length !== input.rows.length || data.rows.some((row, i) => {
        const source = input.rows[i]!;
        return row.count !== source.count || row.points !== source.points || row.skillId !== source.skillId ||
          row.level !== source.level || row.type !== source.type || row.matches.some(match =>
            (input.materials === 'unopened' && match.openedBefore) || (source.level !== null && source.level !== match.level));
      })) throw new Error('覆盖回执与大纲不一致。');
      return data;
    },
  });
  const pending = useQuery({
    ...local, enabled: includePending, gcTime: 0, queryKey: [...assessmentKey(scope), 'pending'],
    queryFn: async ({ signal }) => scoped(scope, PendingQuestionsSchema.parse(
      usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'pending' })
        : await assessmentRequest(scope, 'pending', undefined, signal))),
  });
  const review = useMutation({
    ...local, mutationFn: async (input: ReviewQuestion) => {
      const result = QuestionDecisionSchema.parse(usesLocalReview(scope.userId)
        ? await writeAssessment(scope.language, { kind: 'review', input })
        : await assessmentRequest(scope, 'review', input));
      if (result.requestId !== input.requestId || result.versionId !== input.versionId ||
        result.state !== (input.action === 'approve' ? 'approved' : 'excluded')) throw new Error('审核回执不符，请核对题库。');
      return result;
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: assessmentKey(scope) });
    },
  });
  return { coverage, pending, review };
}
