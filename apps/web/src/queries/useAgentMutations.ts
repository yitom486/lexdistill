import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ObjectiveAnswerResultSchema,
  QuizGradingResultSchema,
  type ObjectiveAnswerInput,
  type QuizGradingResult,
} from '@lexdistill/protocol';
import { useGatewayStore } from '../stores/useGatewayStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { QUERY_KEYS } from './query-keys.js';

export interface SubjectiveGradePayload {
  requestId: string;
  questionId: string;
  prompt: string;
  standardAnswer: string;
  userSubmission: string;
  testedSkillId: string;
  contextSentence?: string;
  language?: 'ja' | 'en' | 'ko';
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { userMessage?: string } };
    if (typeof body?.error?.userMessage === 'string' && body.error.userMessage.trim()) {
      return body.error.userMessage;
    }
  } catch {
    // 响应非 JSON 时保留兜底提示
  }
  return fallback;
}

/** Only committed answers update learning queries and the persisted profile mirror. */
export function useSubmitQuizMutation() {
  const queryClient = useQueryClient();
  const userId = useUserProfileStore(s => s.profile.userId);

  return useMutation({
    mutationFn: async (payload: ObjectiveAnswerInput) => {
      const response = await fetch(`${GATEWAY_BASE_URL}/api/practice/answers/${encodeURIComponent(userId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.userMessage ?? '保存作答失败，请重试。');
      return ObjectiveAnswerResultSchema.parse(body);
    },
    onSuccess: () => {
      void useUserProfileStore.getState().fetchProfile(userId);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY });
    },
  });
}

/** 自适应出题（HTTP learning.content） */
export function useGenerateAdaptiveQuizMutation() {
  const queryClient = useQueryClient();
  const userId = useUserProfileStore(s => s.profile.userId);

  return useMutation({
    mutationFn: async (options?: { weaknessSkillId?: string; count?: number; targetLanguage?: string }) => {
      const targetLanguage =
        options?.targetLanguage || useUserProfileStore.getState().profile.targetLanguage || 'ja';
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/questions/${encodeURIComponent(userId)}/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(options?.weaknessSkillId ? { weaknessSkillId: options.weaknessSkillId } : {}),
            ...(typeof options?.count === 'number' ? { count: options.count } : {}),
            targetLanguage,
          }),
        }
      );
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, '准备题目失败，请稍后重试。'));
      }
      return response.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.QUESTIONS });
    },
  });
}

/** 主观题真 AI 批改（走 TextbookGrading preview 通道；无模型配置大声报错） */
export function useGradeSubjectiveMutation() {
  const queryClient = useQueryClient();
  const userId = useUserProfileStore(s => s.profile.userId);

  return useMutation({
    retry: false,
    mutationFn: async (payload: SubjectiveGradePayload): Promise<QuizGradingResult> => {
      const prefs = usePreferencesStore.getState();
      const runtimeId = prefs.agentRuntimeId;
      const model = (runtimeId ? prefs.runtimeModels[runtimeId] : undefined) || prefs.coachModelId || undefined;
      const effort = (runtimeId ? prefs.runtimeEfforts[runtimeId] : undefined) || prefs.coachEffort || undefined;
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/${encodeURIComponent(userId)}/grade-subjective`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            ...(runtimeId ? { runtimeId } : {}),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          }),
        }
      );
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, '批改服务暂时不可用，请稍后重试。'));
      }
      const data: unknown = await response.json();
      const parsed = QuizGradingResultSchema.safeParse(data);
      if (!parsed.success || (data as { requestId?: unknown }).requestId !== payload.requestId ||
          parsed.data.questionId !== payload.questionId || parsed.data.userSubmission !== payload.userSubmission.trim()) {
        throw new Error('批改回执不匹配，请核对原答案。');
      }
      return parsed.data;
    },
    onSuccess: (result) => {
      if (result.mistakeRecorded) {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
      }
    },
  });
}
