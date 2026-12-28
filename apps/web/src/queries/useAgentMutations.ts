import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ObjectiveAnswerResultSchema,
  QuizGradingResultSchema,
  type AssessmentModel,
  type ObjectiveAnswerInput,
  type QuizGradingResult,
} from '@lexdistill/protocol';
import { useGatewayStore } from '../stores/useGatewayStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { practiceHistoryKey } from './assessment.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useLocalContent } from '../platform/content.js';
import { normalizeTrackLanguage } from '../learning/learning-shell.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { usesLocalReview } from '../platform/local-review.js';
import { submitLocalQuizAnswer } from '../platform/notebook.js';

export interface SubjectiveGradePayload {
  selection: AssessmentModel | undefined;
  verifyOnly: boolean;
  requestId: string;
  questionId: string;
  prompt: string;
  standardAnswer: string;
  userSubmission: string;
  testedSkillId: string;
  contextSentence?: string;
  language: 'ja' | 'en' | 'ko';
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
  const userId = useUserProfileStore(s => s.profile.userId || DEFAULT_USER_ID);
  const local = usesLocalReview(userId);

  return useMutation({
    ...(local ? curriculumOptions : {}),
    mutationFn: async (payload: ObjectiveAnswerInput) => {
      if (local) return submitLocalQuizAnswer(payload);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/practice/answers/${encodeURIComponent(userId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.userMessage ?? '保存作答失败，请重试。');
      return ObjectiveAnswerResultSchema.parse(body);
    },
    onSuccess: (_, { language }) => {
      void queryClient.invalidateQueries({ queryKey: practiceHistoryKey({ userId, language }) });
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

/** 自适应出题；默认桌面和带练走同一份本机模板。 */
export function useGenerateAdaptiveQuizMutation() {
  const queryClient = useQueryClient();
  const userId = useUserProfileStore(s => s.profile.userId);

  const local = usesLocalReview(userId);
  const localContent = useLocalContent();
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (options?: { weaknessSkillId?: string; count?: number; targetLanguage?: string }) => {
      const targetLanguage =
        options?.targetLanguage || useUserProfileStore.getState().profile.targetLanguage || 'ja';
      if (local) {
        const skillId = options?.weaknessSkillId?.trim() || undefined;
        const rawCount = options?.count ?? 1;
        const { questions, summary } = await localContent({
          kind: 'quiz',
          language: normalizeTrackLanguage(targetLanguage),
          count: Number.isFinite(rawCount) ? Math.max(1, Math.min(20, Math.floor(rawCount))) : 1,
          skillId,
          difficulty: 2,
          collect: true,
        });
        return {
          targetSkillId: skillId ?? 'adaptive',
          targetSkillName: 'learning.content 自适应组卷',
          adaptationReason: summary,
          questions,
        };
      }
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
      if (!local) void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.QUESTIONS });
    },
  });
}

function legacyWritingOptions() {
  const prefs = usePreferencesStore.getState();
  const runtimeId = prefs.agentRuntimeId;
  return {
    runtimeId,
    model: prefs.runtimeModels[runtimeId] || prefs.coachModelId,
    effort: prefs.runtimeEfforts[runtimeId] || prefs.coachEffort,
  };
}

/** 主观题真 AI 批改（走 TextbookGrading preview 通道；无模型配置大声报错） */
export function useGradeSubjectiveMutation() {
  const queryClient = useQueryClient();
  const userId = useUserProfileStore(s => s.profile.userId);

  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async (payload: SubjectiveGradePayload): Promise<QuizGradingResult | null> => {
      const { selection, verifyOnly, ...submission } = payload;
      if (!selection && !verifyOnly) throw new Error('请先选择批改模型。');
      // 旧草稿没有保存当时的选择。只能按旧格式核对本地指纹，不能据此发起模型调用。
      const { runtimeId, model, effort } = selection
        ? { runtimeId: selection.runtimeId, model: selection.modelId, effort: selection.effort }
        : legacyWritingOptions();
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/${encodeURIComponent(userId)}/grade-subjective${verifyOnly ? '/receipt' : ''}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...submission,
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
      if (verifyOnly && data && typeof data === 'object' && 'status' in data && data.status === 'absent'
        && 'requestId' in data && data.requestId === payload.requestId) return null;
      const parsed = QuizGradingResultSchema.safeParse(data);
      if (!parsed.success || (data as { requestId?: unknown }).requestId !== payload.requestId ||
          parsed.data.questionId !== payload.questionId || parsed.data.userSubmission !== payload.userSubmission.trim()) {
        throw new Error('批改回执不匹配，请核对原答案。');
      }
      return parsed.data;
    },
    onSuccess: (result, { language }) => {
      if (!result) return;
      void queryClient.invalidateQueries({ queryKey: practiceHistoryKey({ userId, language }) });
      if (result.mistakeRecorded) {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
      }
    },
  });
}
