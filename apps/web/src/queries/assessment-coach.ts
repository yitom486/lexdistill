import { useEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CoachPreviewSchema, FocusPreviewSchema, type FocusTarget } from '@lexdistill/protocol';
import { assessmentRequest, scoped, type AssessmentScope } from './assessment.js';

const local = { retry: false, networkMode: 'always', gcTime: 0 } as const;

export function useCoachPreview(scope: AssessmentScope, paperId: string) {
  return useEvidencePreview(scope, 'coach', paperId, () => ({ paperId }), (raw: unknown) => {
    const data = scoped(scope, CoachPreviewSchema.parse(raw));
    if (data.paperId !== paperId) throw new Error('试卷已变化，请重新读取。');
    return data;
  });
}

export function useFocusPreview(scope: AssessmentScope) {
  return useEvidencePreview(scope, 'focus', '', (target: FocusTarget) => target, (raw, target) => {
    const data = scoped(scope, FocusPreviewSchema.parse(raw));
    if (data.focus.paperId !== target.paperId || data.focus.ordinal !== target.ordinal ||
      data.context.language !== scope.language) throw new Error('预览与当前分项不符，请重新读取。');
    return data;
  });
}

function useEvidencePreview<I = void, R extends { token: string } = { token: string }>(
  scope: AssessmentScope, route: 'coach' | 'focus', owner: string,
  body: (input: I) => unknown, parse: (raw: unknown, input: I) => R,
) {
  const grant = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const { userId, language } = scope;
  const preview = useMutation({
    ...local,
    mutationFn: async (input: I) => {
      const run = new AbortController();
      pending.current = run;
      const response = await assessmentRequest(scope, route + '-preview', body(input), run.signal);
      if (run.signal.aborted) throw new Error('本次预览已关闭。');
      const data = parse(response, input);
      grant.current = data.token;
      return data;
    },
  });
  const dismiss = useMutation({
    ...local,
    mutationFn: async () => {
      const token = grant.current;
      if (token) await assessmentRequest(scope, route + '-revoke', { token });
    },
    onSettled: () => {
      grant.current = null;
      preview.reset();
    },
  });
  useEffect(() => () => {
    pending.current?.abort();
    const token = grant.current;
    grant.current = null;
    if (token) void assessmentRequest({ userId, language }, route + '-revoke', { token }).catch(() => undefined);
  }, [userId, language, owner, route]);
  return { preview, dismiss };
}
