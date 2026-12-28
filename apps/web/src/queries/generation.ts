import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { SettledBankGradeSchema, GenerationTaskSnapshotSchema, GenerationRunStateSchema, GenerationStartReceiptSchema, GenerationTaskCreatedSchema, type GenerationRunState } from '@lexdistill/protocol';
import type { BankSubmissionRecord, GenerationTaskSnapshot, GenerationTaskSummary } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { usesLocalReview } from '../platform/local-review.js';
import type { z } from 'zod';
import type {
  GenerationReviewPaperSchema, GenerationStudentPaperSchema, TargetLanguageCode, GenerationPresetBudget, GenerationSuggestion,
} from '@lexdistill/protocol';
import { localGenerationSuggestion, localResolvePreset } from '../platform/generation-presets.js';
import { localGeneration, localGenerationAudio, localGenerationObjective, localGenerationSubjective } from '../platform/generation.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { localPresets } from '../platform/catalog.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { audioChunksToBlob, parsePcmRate } from '../lib/pcm-audio.js';

export type GenerationStudentPaper = z.infer<typeof GenerationStudentPaperSchema>;
export type GenerationReviewPaper = z.infer<typeof GenerationReviewPaperSchema>;
export type GenerationStudentItem = GenerationStudentPaper['items'][number];
export type ReleasedQuestion = Extract<GenerationReviewPaper['items'][number], { reviewed: true }>['question'];

export type { GenerationRunState } from '@lexdistill/protocol';

function taskReceipt(data: unknown, userId: string, taskId: string) {
  const parsed = GenerationTaskSnapshotSchema.safeParse(data);
  if (!parsed.success || parsed.data.binding.userId !== userId || parsed.data.binding.taskId !== taskId) {
    throw new Error('任务详情与当前学员或任务不匹配，请刷新。');
  }
  return parsed.data;
}

export interface GenerationPreset {
  id: string;
  version: string;
  promptVersion: string;
  name: string;
  description: string;
  categoryCounts: Record<string, number>;
  listeningModes?: Record<string, number> | undefined;
  allowedAnswerTypes: string[];
  objective: string;
}

export interface ResolvedPreset {
  presetId: string;
  presetVersion: string;
  config: GenerationTaskSnapshot['config'];
  blueprint: NonNullable<GenerationTaskSnapshot['blueprint']>;
  objective: string;
  budgetNote: { newQuestionsMax: number; finalPaperItems: number };
}

export type PresetSuggestion = GenerationSuggestion;

/** 版本化预设族（后端单一事实源）。 */
export function useGenerationPresetsQuery(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useQuery<GenerationPreset[]>({
    ...(local && { networkMode: 'always', retry: false }),
    queryKey: [...QUERY_KEYS.GENERATION_TASKS, 'presets', local ? 'desktop' : 'gateway'],
    queryFn: async () => {
      if (local) return localPresets();
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/presets`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载预设失败'));
      return (await res.json()) as GenerationPreset[];
    },
  });
}

/** 智能建议：只读画像、错题与授权教材，无数据用可见默认值。 */
export function useGenerationSuggestionQuery(userId = DEFAULT_USER_ID, language?: TargetLanguageCode) {
  const local = usesLocalReview(userId);
  return useQuery<PresetSuggestion>({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    queryKey: [...QUERY_KEYS.GENERATION_TASKS, 'suggest', userId, language ?? '', local ? 'desktop' : 'gateway'],
    queryFn: async () => {
      if (local) return localGenerationSuggestion(language);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/suggest/${encodeURIComponent(userId)}${language ? `?language=${encodeURIComponent(language)}` : ''}`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载出题建议失败'));
      return (await res.json()) as PresetSuggestion;
    },
  });
}

export interface ResolvePresetInput {
  presetId: string;
  language: TargetLanguageCode;
  targetLevel: string;
  modelId: string;
  audio?: {
    providerId: string; modelId: string; maleVoice: string; femaleVoice: string;
    narratorVoice: string; speed: number; timeoutMs: number;
  } | undefined;
  categoryCounts?: Record<string, number> | undefined;
  listeningModes?: Record<string, number> | undefined;
}

/** 后端计算并验证预算（预设基线＋用户微调），不创建任务。 */
export function useResolvePresetMutation(
  userId = DEFAULT_USER_ID, preset?: GenerationPreset, preview?: GenerationPresetBudget,
) {
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (input: ResolvePresetInput) => {
      if (local) return localResolvePreset(input, preset, preview);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/presets/resolve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '预算校验失败'));
      return (await res.json()) as ResolvedPreset;
    },
  });
}

function readErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const message = (body as { error?: { userMessage?: string } }).error?.userMessage;
    if (message) return message;
  }
  return fallback;
}

async function postJson<T>(url: string, payload: unknown, fallback: string): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), fallback));
  return (await res.json()) as T;
}

/** 任务列表（重开/断开恢复用） */
export function useGenerationTasksQuery(userId: string, language: TargetLanguageCode) {
  const local = usesLocalReview(userId);
  return useQuery<GenerationTaskSummary[]>({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    queryKey: [...QUERY_KEYS.GENERATION_TASKS, userId, language, local ? 'desktop' : 'gateway'],
    queryFn: async () => {
      if (local) return localGeneration(language, { kind: 'list' });
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}?lang=${language}`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载出题任务失败'));
      const rows: GenerationTaskSummary[] = await res.json();
      if (!Array.isArray(rows) || rows.some(row => row.language !== language)) {
        throw new Error('出题任务与当前学习语种不符。');
      }
      return rows;
    },
  });
}

/** 任务快照；ACTIVE 时轮询直到关闭 */
export function useGenerationTaskQuery(userId: string, taskId: string | null, language: TargetLanguageCode, poll = true) {
  const local = usesLocalReview(userId);
  return useQuery<GenerationTaskSnapshot>({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    queryKey: [...QUERY_KEYS.GENERATION_TASK, userId, taskId, language, local ? 'desktop' : 'gateway'],
    enabled: Boolean(taskId),
    refetchInterval: (query) => (poll && !query.state.error && query.state.data?.status === 'ACTIVE' ? 1500 : false),
    queryFn: async () => {
      if (!taskId) throw new Error('请选择出题任务。');
      if (local) return localGeneration(language, { kind: 'task', taskId });
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载任务状态失败'));
      return taskReceipt(await res.json(), userId, taskId);
    },
  });
}

/** 后台运行态；运行时轮询 */
export function useGenerationRunStateQuery(userId = DEFAULT_USER_ID, taskId: string | null) {
  return useQuery<GenerationRunState>({
    queryKey: [...QUERY_KEYS.GENERATION_RUN, userId, taskId],
    enabled: Boolean(taskId),
    refetchInterval: (query) => (query.state.data?.running ? 1500 : false),
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId!)}/run-state`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载运行状态失败'));
      const row = GenerationRunStateSchema.safeParse(await res.json());
      if (!row.success || row.data.taskId !== taskId) throw new Error('运行状态与当前任务不匹配，请刷新。');
      return row.data;
    },
  });
}

export interface CreateGenerationTaskInput {
  sessionId: string;
  turnId: string;
  config: GenerationTaskSnapshot['config'];
  blueprint?: GenerationTaskSnapshot['blueprint'];
  objective?: string;
}

/** 创建冻结任务 */
export function useCreateGenerationTaskMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateGenerationTaskInput) => {
      const result = await postJson<unknown>(`${GATEWAY_BASE_URL}/api/generation/tasks`,
        { userId, sessionId: input.sessionId, turnId: input.turnId, config: input.config, blueprint: input.blueprint ?? undefined, objective: input.objective },
        '创建出题任务失败');
      const row = GenerationTaskCreatedSchema.safeParse(result);
      if (!row.success || row.data.binding.userId !== userId || row.data.binding.sessionId !== input.sessionId ||
          row.data.binding.turnId !== input.turnId) throw new Error('出题任务归属无法确认，请先核对任务列表。');
      return row.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_TASKS, userId] });
    },
  });
}

/** 后台启动出题（202 接受；409 为运行中） */
export function useStartGenerationRunMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}/run`, { method: 'POST' });
      if (res.status === 202) {
        const row = GenerationStartReceiptSchema.safeParse(await res.json());
        if (!row.success || row.data.taskId !== taskId) throw new Error('未能确认当前任务已启动，请刷新。');
        return row.data;
      }
      throw new Error(readErrorMessage(await res.json().catch(() => null), '启动出题失败'));
    },
    onSuccess: (_data, taskId) => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_TASK, userId, taskId] });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_RUN, userId, taskId] });
    },
  });
}

/** 取消任务（运行中则中断模型与语音） */
export function useCancelGenerationTaskMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (taskId: string) => {
      const raw = await postJson<unknown>(
        `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}/cancel`, {}, '取消任务失败');
      const task = taskReceipt(raw, userId, taskId);
      if (task.status === 'ACTIVE') throw new Error('任务仍在运行，请稍后刷新进度。');
      return task;
    },
    onSuccess: (_data, taskId) => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_TASK, userId, taskId] });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_RUN, userId, taskId] });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_TASKS, userId] });
    },
  });
}

/** 作答/批改后失效同一试卷、复盘、错题与进度的所有读口。 */
export function invalidateBankAnswerQueries(
  queryClient: QueryClient, userId: string, taskId: string, paperId: string, localLanguage?: TargetLanguageCode,
): void {
  void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_SUBMISSIONS, userId, taskId, paperId] });
  // 同一题可以用于多份卷子，已判分后这些卷子的复盘资格会同时变化。
  const scope = localLanguage ? [userId] : [userId, taskId, paperId];
  void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_PAPER, ...scope] });
  if (localLanguage) {
    for (const queryKey of [
      QUERY_KEYS.PROFILE, QUERY_KEYS.ACTIVITY_HISTORY, QUERY_KEYS.LEARNING_ANALYSIS,
      [...QUERY_KEYS.DAILY_PLAN, userId], [...QUERY_KEYS.QUESTIONS, userId, localLanguage],
      [...QUERY_KEYS.ASSESSMENT, userId, localLanguage, 'history'],
      [...QUERY_KEYS.GENERATION_TASKS, 'suggest', userId, localLanguage],
    ]) void queryClient.invalidateQueries({ queryKey });
  }
  void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.GENERATION_TASK, userId, taskId] });
  void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
  void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
}

/** 试卷下用户自己的作答保留（重开恢复用，不含参考答案）。 */
export function useBankSubmissionsQuery(userId: string, taskId: string | null, paperId: string | null, language: TargetLanguageCode) {
  const local = usesLocalReview(userId);
  return useQuery<BankSubmissionRecord[]>({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    queryKey: [...QUERY_KEYS.GENERATION_SUBMISSIONS, userId, taskId, paperId, language, local ? 'desktop' : 'gateway'],
    enabled: Boolean(taskId && paperId),
    queryFn: async () => {
      if (!taskId || !paperId) throw new Error('请选择出题任务和试卷。');
      if (local) return localGeneration(language, { kind: 'submissions', taskId, paperId });
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}/papers/${encodeURIComponent(paperId)}/submissions`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载作答记录失败'));
      return (await res.json()) as BankSubmissionRecord[];
    },
  });
}

/** 显式批改：只传模型偏好（可空，用任务冻结模型），不接受客户端分数。 */
export function useGradeBankSubjectiveMutation(userId: string, language: TargetLanguageCode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { taskId: string; paperId: string; submissionId: string; model?: string }) => {
      // 批改走所选运行时（缺席走默认 codex-native）。
      const runtimeId = usePreferencesStore.getState().agentRuntimeId;
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(input.taskId)}/papers/${encodeURIComponent(input.paperId)}/answers/subjective/${encodeURIComponent(input.submissionId)}/grade`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...(input.model ? { model: input.model } : {}), ...(runtimeId ? { runtimeId } : {}) }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(readErrorMessage(body, '批改失败'));
      const parsed = SettledBankGradeSchema.safeParse(body);
      if (!parsed.success || parsed.data.submissionId !== input.submissionId) {
        throw new Error('无法核对本次批改结果，请刷新作答记录。');
      }
      return parsed.data;
    },
    onSettled: (_data, _error, input) => {
      invalidateBankAnswerQueries(queryClient, userId, input.taskId, input.paperId, usesLocalReview(userId) ? language : undefined);
    },
  });
}

/** 试卷：作答态学生视图 / 复盘态按已作答逐题释放 */
export function useGenerationPaperQuery(userId: string, taskId: string | null, paperId: string | null, language: TargetLanguageCode, review = false) {
  const local = usesLocalReview(userId);
  return useQuery<GenerationStudentPaper | GenerationReviewPaper>({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    queryKey: [...QUERY_KEYS.GENERATION_PAPER, userId, taskId, paperId, review ? 'review' : 'attempt', language, local ? 'desktop' : 'gateway'],
    enabled: Boolean(taskId && paperId),
    queryFn: async () => {
      if (!taskId || !paperId) throw new Error('请选择出题任务和试卷。');
      if (local) return localGeneration(language, { kind: 'paper', taskId, paperId, view: review ? 'review' : 'attempt' });
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}/papers/${encodeURIComponent(paperId)}${review ? '?view=review' : ''}`);
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载试卷失败'));
      return (await res.json()) as GenerationStudentPaper | GenerationReviewPaper;
    },
  });
}

export interface BankAnswerInput {
  taskId: string;
  paperId: string;
  questionId: string;
  submissionId: string;
  userAnswer: string;
  timeSpentMs?: number;
}

function useBankAnswerMutation<T>(userId: string, language: TargetLanguageCode, kind: 'objective' | 'subjective',
  save: (language: TargetLanguageCode, input: BankAnswerInput) => Promise<T>) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && { ...curriculumOptions, gcTime: 0 }),
    mutationFn: async (input: BankAnswerInput) => local ? save(language, input) : postJson<T>(
      `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(input.taskId)}/papers/${encodeURIComponent(input.paperId)}/answers/${kind}`,
      { submissionId: input.submissionId, questionId: input.questionId, userAnswer: input.userAnswer, timeSpentMs: input.timeSpentMs ?? 0 },
      '提交答案失败'),
    onSettled: (_data, error, input) => {
      // 本地事务可能已提交，但回执丢失。重新读取持久记录，重试仍沿用原编号。
      if (local || !error) invalidateBankAnswerQueries(queryClient, userId, input.taskId, input.paperId, local ? language : undefined);
    },
  });
}

export function useSubmitBankObjectiveMutation(userId: string, language: TargetLanguageCode) {
  return useBankAnswerMutation(userId, language, 'objective', localGenerationObjective);
}

/** 保存和显式批改独立。只有短答精确匹配可由本地规则直接判对。 */
export function useSubmitBankSubjectiveMutation(userId: string, language: TargetLanguageCode) {
  return useBankAnswerMutation(userId, language, 'subjective', localGenerationSubjective);
}

export interface GenerationAudioScope {
  userId: string;
  taskId: string;
  paperId: string;
  language: TargetLanguageCode;
  audio: GenerationTaskSnapshot['audio'];
  reviewOnly: boolean;
}

export function useGenerationAudioMutation(scope: GenerationAudioScope) {
  const { userId, taskId, paperId, language } = scope;
  return useMutation({
    ...curriculumOptions, gcTime: 0,
    mutationFn: async ({ materialId, signal }: { materialId: string; signal: AbortSignal }) => {
      signal.throwIfAborted();
      if (usesLocalReview(userId)) {
        const summary = scope.audio.find(a => a.materialId === materialId);
        if (!summary) throw new Error('本卷未保存这段听力音频。');
        const { bytes, mimeType } = await localGenerationAudio(language, taskId, paperId, summary);
        signal.throwIfAborted();
        return audioChunksToBlob([bytes], mimeType, parsePcmRate(mimeType));
      }
      if (scope.reviewOnly) throw new Error('当前档案无法读取本地听力音频。');
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/generation/tasks/${encodeURIComponent(userId)}/${encodeURIComponent(taskId)}/audio/${encodeURIComponent(materialId)}`,
        { signal });
      if (!res.ok) throw new Error(readErrorMessage(await res.json().catch(() => null), '加载听力音频失败'));
      const mimeType = res.headers.get('Content-Type') || 'audio/wav';
      const bytes = new Uint8Array(await res.arrayBuffer());
      return audioChunksToBlob([bytes], mimeType, parsePcmRate(mimeType));
    },
  });
}
