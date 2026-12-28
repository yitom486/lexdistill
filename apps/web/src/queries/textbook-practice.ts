import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TextbookExerciseAttemptSchema, TextbookGrowthResponseSchema, type ExerciseSnapshot, type SubmitTextbookExercise } from '@lexdistill/protocol';
import { BusinessError, translateToBusinessError } from '@lexdistill/shared';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { usesLocalReview } from '../platform/local-review.js';
import { readGrowth, submitObjective } from '../platform/textbook-request.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok) {
    const error = typeof body === 'object' && body && 'error' in body ? body.error : undefined;
    const message = typeof error === 'object' && error && 'userMessage' in error && typeof error.userMessage === 'string' ? error.userMessage : '批改服务暂时不可用，请重试';
    throw new BusinessError('E_GRADING_REQUEST_FAILED', message, 'NETWORK', true);
  }
  return body;
}
export const textbookHistoryKey = (userId: string, documentId: string, chapterId: string) => ['textbook-practice', userId, documentId, chapterId] as const;
export function useTextbookExerciseMutation(documentId: string, chapterId: string,
  question?: Pick<ExerciseSnapshot, 'exercise' | 'language'>, owner?: string) {
  const profileId = useUserProfileStore(state => state.profile.userId);
  const userId = owner ?? (profileId || DEFAULT_USER_ID);
  const local = question && usesLocalReview(userId);
  const client = useQueryClient();
  return useMutation({
    ...(local && { networkMode: 'always' } as const),
    mutationFn: async (input: SubmitTextbookExercise) => {
      if (local) {
        try {
          return await submitObjective(documentId, chapterId, question, input);
        } catch (cause) {
          throw new BusinessError('E_TEXTBOOK_SUBMIT', cause instanceof Error ? cause.message : '本地判分失败，请重试。', 'VALIDATION', true);
        }
      }
      if (owner) throw new BusinessError('E_TEXTBOOK_OWNER', '当前档案不支持离线判分。', 'VALIDATION');
      try {
        // 批改走所选运行时（缺席走默认 codex-native）。
        const runtimeId = usePreferencesStore.getState().agentRuntimeId;
        const response = await fetch(`${GATEWAY_BASE_URL}/api/textbook-practice/${encodeURIComponent(userId)}/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...(runtimeId ? { runtimeId } : {}) }) });
        return TextbookExerciseAttemptSchema.parse(await readResponse(response));
      } catch (cause) { throw translateToBusinessError(cause, 'submitTextbookExercise'); }
    },
    retry: false,
    onSuccess: result => {
      if (result.temporary) return;
      void client.invalidateQueries({ queryKey: textbookHistoryKey(userId, documentId, chapterId) });
      for (const queryKey of [QUERY_KEYS.ACTIVITY_HISTORY, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.DAILY_TASK]) {
        void client.invalidateQueries({ queryKey });
      }
    },
  });
}
export function useTextbookGrowth(documentId: string, chapterId: string, enabled: boolean, owner?: string) {
  const profileId = useUserProfileStore(state => state.profile.userId);
  const userId = owner ?? (profileId || DEFAULT_USER_ID);
  const local = usesLocalReview(userId);
  return useQuery({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: [...textbookHistoryKey(userId, documentId, chapterId), 'growth'], enabled,
    queryFn: async () => {
      if (local) return readGrowth(documentId, chapterId);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/textbook-practice/${encodeURIComponent(userId)}/growth?${new URLSearchParams({ documentId, chapterId })}`);
      return TextbookGrowthResponseSchema.parse(await readResponse(response));
    } });
}
