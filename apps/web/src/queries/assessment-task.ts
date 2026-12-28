import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AssessmentModelStatusSchema, type AssessmentModelRequest } from '@lexdistill/protocol';
import { usesLocalReview } from '../platform/local-review.js';
import { localAssessment } from '../platform/assessment.js';
import { assessmentKey, assessmentRequest, type AssessmentScope } from './assessment.js';

const local = { networkMode: 'always', retry: false, gcTime: 0, meta: { reportsErrorInline: true } } as const;

/** Paid work is always an explicit mutation. A recheck only reads its receipt. */
export function useAssessmentTask<I extends AssessmentModelRequest, R extends { requestId: string }>(
  scope: AssessmentScope, route: 'generate' | 'coach' | 'blind-check' | 'pdf-exam', parse: (data: unknown, input: I) => R,
) {
  const client = useQueryClient();
  const active = useRef<{ controller: AbortController; id: string } | null>(null);
  const { userId, language } = scope;
  const status = useMutation({
    ...local, mutationFn: async ({ id, cancel }: { id: string; cancel: boolean }) => {
      const data = !cancel && usesLocalReview(userId)
        ? await localAssessment(language, { kind: 'status', id })
        : await assessmentRequest(scope, 'model-requests/' + encodeURIComponent(id) + (cancel ? '/cancel' : ''),
        cancel ? {} : undefined);
      const receipt = AssessmentModelStatusSchema.parse(data);
      if (receipt.requestId !== id || receipt.action !== (route === 'coach' ? 'coach' : 'questions')) {
        throw new Error('请求身份不符。');
      }
      return receipt;
    },
  });
  const task = useMutation({
    ...local, mutationKey: [...assessmentKey(scope), route],
    mutationFn: async (input: I) => {
      const run = active.current;
      if (run?.id !== input.requestId) throw new Error('本次任务已撤回。');
      const value = parse(await assessmentRequest(scope, route, input, run.controller.signal), input);
      if (value.requestId !== input.requestId || run.controller.signal.aborted) throw new Error('请求回执不符或已撤回。');
      return value;
    },
    onSettled: async (_, __, input) => {
      if (active.current?.id === input.requestId) active.current = null;
      if (route === 'coach') void client.invalidateQueries({ queryKey: [...assessmentKey(scope), 'profile'] });
      if (route === 'blind-check') await client.invalidateQueries({ queryKey: [...assessmentKey(scope), 'pending'] });
      if (route === 'generate' || route === 'pdf-exam') {
        for (const key of ['pending', 'library']) void client.invalidateQueries({ queryKey: [...assessmentKey(scope), key] });
      }
    },
  });
  // The abort signal handles disconnects. The explicit stop also covers WebViews
  // where a fetch cancellation does not reach the native HTTP listener.
  useEffect(() => () => {
    const run = active.current;
    active.current = null;
    if (run) {
      run.controller.abort();
      void assessmentRequest({ userId, language }, 'model-requests/' + encodeURIComponent(run.id) + '/cancel', {}).catch(() => undefined);
    }
  }, [userId, language]);
  const start = (input: I) => {
    if (active.current || status.isPending) return;
    status.reset();
    active.current = { controller: new AbortController(), id: input.requestId };
    task.mutate(input);
  };
  const check = (cancel: boolean) => {
    const id = task.variables?.requestId;
    if (id && !status.isPending) status.mutate({ id, cancel });
  };
  return { task, status, start, check };
}
