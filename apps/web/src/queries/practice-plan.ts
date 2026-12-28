import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PracticeBlockSpec, PracticeItemAttempt, PracticePlanRun, PracticePlanTemplate } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage } from '../learning/learning-shell.js';

import { localStartPlacement, localFinishPlacement, type PlacementPaper } from '../platform/placement.js';
import { PracticeSuggestionSchema } from '@lexdistill/protocol';
import { localAssessment } from '../platform/assess.js';
import { usesLocalReview } from '../platform/local-review.js';
import { curriculumOptions } from '../platform/curriculum.js';
import {
  localPracticeProposal, localPracticeTemplates, localPracticeRun, localPracticeItems, localPracticeSummary,
  localWriteTemplate, localDeleteTemplate, localStartPracticeRun, localSavePracticeDraft, localAssemblePracticeRun,
  localSubmitObjective, localSubmitSubjective, type SubjectiveSubmission, localFinalizePracticeRun, practiceRunsKey, type ObjectiveSubmission, type StartRun, type SaveDraft,
} from '../platform/practice-plan.js';

function usePracticeScope(userIdOverride?: string, langOverride?: string) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = userIdOverride || profile.userId || DEFAULT_USER_ID;
  const language = normalizeTrackLanguage(langOverride || profile.targetLanguage);
  return { userId, language, local: usesLocalReview(userId) };
}

/** 练习计划模板列表 */
export function usePracticeTemplatesQuery(userIdOverride?: string, langOverride?: string) {
  const { userId, language: targetLanguage, local } = usePracticeScope(userIdOverride, langOverride);
  return useQuery<PracticePlanTemplate[]>({
    queryKey: [...QUERY_KEYS.PRACTICE_TEMPLATES, userId, targetLanguage],
    ...(local && curriculumOptions),
    queryFn: async () => {
      if (local) return localPracticeTemplates(targetLanguage);
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/templates/${userId}?lang=${targetLanguage}&includeDisabled=1`
      );
      if (!res.ok) throw new Error('加载练习计划模板失败');
      return (await res.json()) as PracticePlanTemplate[];
    },
  });
}

function useTemplateWriteOptions(userId: string, language: PracticePlanTemplate['language']) {
  const client = useQueryClient();
  const local = usesLocalReview(userId);
  return {
    local,
    options: {
      ...(local && curriculumOptions),
      // A response can be lost after commit. Refresh the visible snapshot on errors too.
      onSettled: async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: [...QUERY_KEYS.PRACTICE_TEMPLATES, userId, language] }),
          client.invalidateQueries({ queryKey: [...QUERY_KEYS.DAILY_PLAN, userId] }),
        ]);
      },
    },
  };
}

/** 保存（新建/更新）模板；成功后失效模板列表 */
export function useSavePracticeTemplateMutation(userId: string, language: PracticePlanTemplate['language']) {
  const { local, options } = useTemplateWriteOptions(userId, language);
  return useMutation({
    ...options,
    mutationFn: async ({ template, previous }: { template: PracticePlanTemplate; previous: PracticePlanTemplate | null }) => {
      if (local) return localWriteTemplate(language, { kind: 'save', template, previous });
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/templates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(template),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '保存模板失败');
      }
      return (await res.json()) as PracticePlanTemplate;
    },
  });
}

/** 删除模板 */
export function useDeletePracticeTemplateMutation(userId: string, language: PracticePlanTemplate['language']) {
  const { local, options } = useTemplateWriteOptions(userId, language);
  return useMutation({
    ...options,
    mutationFn: async (previous: PracticePlanTemplate) => {
      if (local) return localDeleteTemplate(language, previous);
      const templateId = previous.id;
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/templates/${userId}/${encodeURIComponent(templateId)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error('删除模板失败');
    },
  });
}

/** P5-E2：启用/停用模板（仅改 enabled，不递增 revision） */
export function useTogglePracticeTemplateMutation(userId: string, language: PracticePlanTemplate['language']) {
  const { local, options } = useTemplateWriteOptions(userId, language);
  return useMutation({
    ...options,
    mutationFn: async (params: { previous: PracticePlanTemplate; enabled: boolean }) => {
      if (local) return localWriteTemplate(language, { kind: 'toggle', ...params });
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/templates/${userId}/${encodeURIComponent(params.previous.id)}/enabled`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: params.enabled }),
        }
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '更新模板状态失败');
      }
      return (await res.json()) as PracticePlanTemplate;
    },
  });
}

/** P5-E2：复制模板（新 id、revision 重置、默认停用） */
export function useCopyPracticeTemplateMutation(userId: string, language: PracticePlanTemplate['language']) {
  const { local, options } = useTemplateWriteOptions(userId, language);
  return useMutation({
    ...options,
    mutationFn: async ({ previous, id }: { previous: PracticePlanTemplate; id: string }) => {
      if (local) return localWriteTemplate(language, { kind: 'copy', previous, id });
      const templateId = previous.id;
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/practice/templates/${userId}/${encodeURIComponent(templateId)}/copy`,
        { method: 'POST' }
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '复制模板失败');
      }
      return (await res.json()) as PracticePlanTemplate;
    },
  });
}

/** 开始一次练习运行（从模板冻结或一次性自定义块） */
export function useStartPracticeRunMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async ({ language, request }: { language: PracticePlanRun['language']; request: StartRun }) => {
      if (local) return localStartPracticeRun(language, request);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, language, templateId: request.template?.id, blocks: request.blocks }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '开始练习失败');
      }
      return (await res.json()) as PracticePlanRun;
    },
    onSettled: async (run, _error, { language }) => {
      if (!local && run) queryClient.setQueryData([...QUERY_KEYS.PRACTICE_RUN, userId, run.id], { run, attempts: [] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DAILY_PLAN, userId] }),
        ...(local ? [
          queryClient.invalidateQueries({ queryKey: practiceRunsKey(userId, language) }),
          queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.PRACTICE_TEMPLATES, userId, language] }),
        ] : []),
      ]);
    },
  });
}

/** 读取运行 + 其尝试 */
export function usePracticeRunQuery(runId: string | null, userIdOverride?: string, langOverride?: string) {
  const { userId, language, local } = usePracticeScope(userIdOverride, langOverride);
  return useQuery<{ run: PracticePlanRun | null; attempts: PracticeItemAttempt[] }>({
    queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId, ...(local ? [language] : [])],
    ...(local && curriculumOptions),
    enabled: Boolean(runId),
    queryFn: async () => {
      if (!runId) throw new Error('缺少练习编号');
      if (local) return localPracticeRun(language, runId);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/${userId}/${runId}`);
      if (!res.ok) throw new Error('加载练习运行失败');
      return (await res.json()) as { run: PracticePlanRun | null; attempts: PracticeItemAttempt[] };
    },
    staleTime: 1000 * 5,
  });
}

/** 保存草稿（主观题写到一半） */
export function useSavePracticeDraftMutation(userId: string, language: PracticePlanRun['language']) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (request: SaveDraft) => {
      if (local) return localSavePracticeDraft(language, request);
      const { runId, itemId, userAnswer } = request;
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, runId, itemId, userAnswer }),
      });
      if (!res.ok) throw new Error('保存草稿失败');
      return (await res.json()) as PracticeItemAttempt;
    },
    // Only the attempt changed. Refreshing the question list could unmount a dirty field on failure.
    onSettled: (_attempt, _error, { runId }) =>
      queryClient.invalidateQueries({
        queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId, ...(local ? [language] : [])],
        exact: true,
      }),
  });
}

/** 提交客观题（即时自动判定） */
export function useSubmitObjectiveMutation(userId: string, language: PracticePlanRun['language'], placement: boolean) {
  const client = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (input: ObjectiveSubmission): Promise<PracticeItemAttempt> => {
      if (local) return localSubmitObjective(language, input, placement);
      const { runId, item, userAnswer } = input;
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/submit-objective`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, runId, itemId: item.itemId, userAnswer }),
      });
      if (!res.ok) throw new Error('提交客观题失败');
      return (await res.json()) as PracticeItemAttempt;
    },
    onSettled: (attempt, _error, { runId }) =>
      refreshAttempts(client, userId, runId, local ? language : undefined, local, attempt && [attempt]),
  });
}

function refreshAttempts(client: ReturnType<typeof useQueryClient>, userId: string, runId: string,
  language: PracticePlanRun['language'] | undefined, local: boolean, rows: PracticeItemAttempt[] | undefined) {
  const key = [...QUERY_KEYS.PRACTICE_RUN, userId, runId, ...(language ? [language] : [])];
  // Keep the entire validated receipt if the follow-up progress read fails.
  if (local && rows) {
    const updated = new Set(rows.map(a => a.itemId));
    client.setQueryData<{ run: PracticePlanRun | null; attempts: PracticeItemAttempt[] }>(key, previous =>
      previous?.run?.id === runId ? {
        ...previous, attempts: [...previous.attempts.filter(a => !updated.has(a.itemId)), ...rows],
      } : previous);
  }
  return client.invalidateQueries({ queryKey: key, exact: true });
}

/** Ordinary desktop plans grade and persist the whole request in one transaction. */
export function useSubmitSubjectiveMutation(userId: string, language: PracticePlanRun['language'], placement: boolean) {
  const client = useQueryClient();
  const desktop = usesLocalReview(userId);
  const local = desktop && !placement;
  const single = useGradeSingleMutation(userId, placement);
  const batch = useGradeBatchMutation(userId, placement);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (request: SubjectiveSubmission): Promise<PracticeItemAttempt[]> => {
      if (local) return localSubmitSubjective(language, request);
      const { runId, items } = request;
      const inputs = items.map(({ item: { itemId, question: q }, userAnswer }) => ({
        itemId, prompt: q.prompt, standardAnswer: q.correctAnswer, userSubmission: userAnswer,
        testedSkillId: q.testedSkillId, language,
      }));
      const grades = new Map<string, Record<string, unknown>>();
      if (request.batch) {
        const result = await batch.mutateAsync(inputs);
        for (const r of result.results) grades.set(r.itemId, r.grading);
      } else {
        const { itemId, ...input } = inputs[0]!;
        grades.set(itemId, { ...await single.mutateAsync(input) });
      }
      if (grades.size !== inputs.length || inputs.some(i => !grades.has(i.itemId))) {
        throw new Error('批改结果与提交题目不匹配');
      }
      const saved = await Promise.allSettled(inputs.map(async ({ itemId, userSubmission }) => {
        const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/submit-subjective`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId, runId, itemId, userAnswer: userSubmission, gradingResult: grades.get(itemId) }),
        });
        if (!res.ok) throw new Error('提交主观题失败');
        return (await res.json()) as PracticeItemAttempt;
      }));
      const rows = saved.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
      if (rows.length !== inputs.length) throw new Error(`${inputs.length - rows.length} 题保存失败，请重试`);
      return rows;
    },
    onSettled: (rows, _error, { runId }) =>
      refreshAttempts(client, userId, runId, desktop ? language : undefined, local, rows),
  });
}

/** 完成运行（原子写学习统计） */
export function useFinalizePracticeRunMutation(userId: string, language: PracticePlanRun['language'], localCompletion: boolean) {
  const local = localCompletion && usesLocalReview(userId);
  const queryClient = useQueryClient();
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (runId: string): Promise<PracticePlanRun> => {
      if (local) return localFinalizePracticeRun(language, runId);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, runId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '完成练习失败');
      }
      return (await res.json()) as PracticePlanRun;
    },
    onSettled: (run, _error, runId) => {
      if (!local && !run) return;
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId] });
      if (usesLocalReview(userId)) void queryClient.invalidateQueries({ queryKey: practiceRunsKey(userId, language) });
      if (!local) void useUserProfileStore.getState().fetchProfile(userId);
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.ASSESSMENT, userId, language, 'history'] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.MISTAKES });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS });
    },
  });
}

/** 独立评测不更改已有作答，桌面直接使用本地规则。 */
export interface AssessBatchResult {
  results: Array<{ itemId: string; grading: Record<string, unknown> }>;
  summary: { total: number; correct: number; averageScore: number; commonIssues: string[] };
}
export function useGradeBatchMutation(userId = DEFAULT_USER_ID, placement = false) {
  const local = !placement && usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (items: Array<{
      itemId: string;
      prompt: string;
      standardAnswer: string;
      userSubmission: string;
      testedSkillId?: string;
      language?: 'en' | 'ja' | 'ko';
    }>) => {
      if (local) return localAssessment(items);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/learning/assess/${userId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'grade_batch', items }),
      });
      if (!res.ok) throw new Error('批量评测失败');
      return (await res.json()) as AssessBatchResult;
    },
  });
}

/** 单题独立评测。定级考主观题仍使用对应档案的评测服务。 */
export interface AssessSingleResult {
  isCorrect: boolean;
  score: number;
  accuracyRate?: number;
  grammarFeedback: string;
  nativeNuanceAdvice: string;
  refinementSuggestion: string;
  mistakeDetected: boolean;
  negativeTransferTag?: string | undefined;
}
export function useGradeSingleMutation(userId = DEFAULT_USER_ID, placement = false) {
  const local = !placement && usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (input: {
      prompt: string;
      standardAnswer: string;
      userSubmission: string;
      testedSkillId?: string;
      language: 'en' | 'ja' | 'ko';
    }) => {
      if (local) return (await localAssessment([{ ...input, itemId: 'single' }])).results[0]!.grading;
      const res = await fetch(`${GATEWAY_BASE_URL}/api/learning/assess/${userId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'grade', ...input }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { userMessage?: string } } | null;
        throw new Error(body?.error?.userMessage ?? '单题批改失败');
      }
      return (await res.json()) as AssessSingleResult;
    },
  });
}

/** 装配运行题目（按块从既有资产装配到 practice_collections） */
export function useAssemblePracticeRunMutation(userId: string, language: PracticePlanRun['language'], placement = false) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (runId: string) => {
      // Desktop placement creates the complete paper atomically at start.
      if (local && placement) throw new Error('定级考试卷不完整，请返回后选择原目标档继续。');
      if (local) return localAssemblePracticeRun(language, runId);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/${userId}/${runId}/assemble`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('装配练习题目失败');
      return (await res.json()) as {
        run: PracticePlanRun;
        blocks: Array<{ blockId: string; collectionId: string; itemCount: number }>;
        totalItems: number;
        skippedBlocks?: Array<{ blockId: string; kind: string; reason?: string | undefined }>;
      };
    },
    onSettled: async (data, _error, runId) => {
      if (!local && !data) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId] }),
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PRACTICE_COLLECTIONS }),
      ]);
    },
  });
}

/** 读取运行的所有题目（按 block 聚合） */
export interface PracticeRunnerItemDTO {
  itemId: string;
  blockId: string;
  gradingMode: 'AUTO_IMMEDIATE' | 'AI_IMMEDIATE' | 'AI_BATCH';
  question: import('@lexdistill/protocol').GeneratedQuestion;
}
export function usePracticeRunItemsQuery(runId: string | null, userIdOverride?: string, langOverride?: string) {
  const { userId, language, local } = usePracticeScope(userIdOverride, langOverride);
  return useQuery<PracticeRunnerItemDTO[]>({
    queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId, 'items', ...(local ? [language] : [])],
    ...(local && curriculumOptions),
    enabled: Boolean(runId),
    queryFn: async () => {
      if (!runId) throw new Error('缺少练习编号');
      if (local) return localPracticeItems(language, runId);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/${userId}/${runId}/items`);
      if (!res.ok) throw new Error('加载练习题目失败');
      return (await res.json()) as PracticeRunnerItemDTO[];
    },
  });
}

/** P5-PhaseD：AI 计划建议草案 */
export interface PracticeProposalDTO {
  proposalId: string;
  userId: string;
  language: 'en' | 'ja' | 'ko';
  suggestedName: string;
  blocks: PracticeBlockSpec[];
  createdAt: string;
  expiresAt: string;
}
export function useProposeTemplateMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (language: 'en' | 'ja' | 'ko') => {
      if (local) return localPracticeProposal(language);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/templates/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, language }),
      });
      if (!res.ok) throw new Error('生成计划建议失败');
      return PracticeSuggestionSchema.parse(await res.json());
    },
  });
}

/** P5-PhaseD：运行汇总与下次建议 */
export interface RunSummaryDTO {
  runId: string;
  userId: string;
  language: 'en' | 'ja' | 'ko';
  source: 'ai' | 'local';
  summary: string;
  totalItems: number;
  submittedCount: number;
  gradedCount: number;
  correctCount: number;
  averageScore: number;
  commonIssues: string[];
  nextPlanSuggestions: string[];
  generatedAt: string;
  failureReason?: string;
}
export function usePracticeRunSummaryQuery(runId: string | null, userIdOverride?: string, langOverride?: string) {
  const { userId, language, local } = usePracticeScope(userIdOverride, langOverride);
  return useQuery<RunSummaryDTO>({
    queryKey: [...QUERY_KEYS.PRACTICE_RUN, userId, runId, 'summary', ...(local ? [language] : [])],
    ...(local && curriculumOptions),
    enabled: Boolean(runId),
    queryFn: async () => {
      if (!runId) throw new Error('缺少练习编号');
      if (local) return localPracticeSummary(language, runId);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/practice/runs/${userId}/${runId}/summary`);
      if (!res.ok) throw new Error('加载运行汇总失败');
      return (await res.json()) as RunSummaryDTO;
    },
  });
}

// ===================== 定级考（跳级通道） =====================

export type PlacementLevel = 'NOVICE' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';

export interface PlacementExamInfo {
  id: string;
  targetLevel: PlacementLevel;
  runId: string;
  status: 'pending' | 'passed' | 'failed';
  accuracy?: number;
}

export interface PlacementFinishInfo {
  passed: boolean;
  accuracy: number;
  graded: number;
  level: PlacementLevel;
  blueprintVersion?: string;
  groups?: Array<{
    key: string;
    label: string;
    items: number;
    distinct: number;
    graded: number;
    correct: number;
    minCorrect: number;
    thin: boolean;
    met: boolean;
  }>;
  uncoveredGroups?: string[];
  failReasons?: string[];
  distinctItems?: number;
}

function placementError(payload: unknown, fallback: string): Error {
  const msg =
    typeof payload === 'object' && payload !== null && 'error' in payload
      ? String(
          ((payload as { error: unknown }).error as { userMessage?: unknown })?.userMessage ??
            fallback
        )
      : typeof payload === 'object' && payload !== null && 'userMessage' in payload
        ? String((payload as { userMessage: unknown }).userMessage)
        : fallback;
  return new Error(msg);
}

/** 开考：目标档须高于当前档；ja/ko 字母量不够会被拒绝并指路字母工作室。 */
export function useStartPlacementMutation(userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (vars: {
      language: 'ja' | 'en' | 'ko';
      targetLevel: PlacementLevel;
    }): Promise<{ exam: PlacementExamInfo; runId: string }> => {
      if (local) return localStartPlacement(vars);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/placement/${encodeURIComponent(userId)}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vars),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw placementError(payload, '开考失败');
      const body = (payload ?? {}) as { exam?: PlacementExamInfo; runId?: unknown };
      if (!body.exam || typeof body.runId !== 'string') throw new Error('开考返回异常');
      return { exam: body.exam, runId: body.runId };
    },
  });
}

/** 交卷：按准确率+字母线判定，过线写档（可重考）。 */
export function useFinishPlacementMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    ...(usesLocalReview(userId) && curriculumOptions),
    mutationFn: async (vars: PlacementPaper): Promise<PlacementFinishInfo> => {
      if (usesLocalReview(userId)) return localFinishPlacement(vars);
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/placement/${encodeURIComponent(userId)}/${encodeURIComponent(vars.examId)}/finish`,
        { method: 'POST' }
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw placementError(payload, '交卷失败');
      const body = (payload ?? {}) as Partial<PlacementFinishInfo>;
      if (typeof body.passed !== 'boolean' || typeof body.accuracy !== 'number') {
        throw new Error('交卷返回异常');
      }
      return {
        passed: body.passed,
        accuracy: body.accuracy,
        graded: typeof body.graded === 'number' ? body.graded : 0,
        level: body.level ?? 'NOVICE',
        ...(typeof body.blueprintVersion === 'string' ? { blueprintVersion: body.blueprintVersion } : {}),
        ...(Array.isArray(body.groups)
          ? { groups: body.groups as NonNullable<PlacementFinishInfo['groups']> }
          : {}),
        ...(Array.isArray(body.uncoveredGroups)
          ? { uncoveredGroups: (body.uncoveredGroups as unknown[]).map((g) => String(g)) }
          : {}),
        ...(Array.isArray(body.failReasons)
          ? { failReasons: (body.failReasons as unknown[]).map((g) => String(g)) }
          : {}),
        ...(typeof body.distinctItems === 'number'
          ? { distinctItems: body.distinctItems }
          : {}),
      };
    },
    onSuccess: (_, { runId }) => {
      for (const queryKey of [QUERY_KEYS.PROFILE, QUERY_KEYS.ACTIVITY_HISTORY, QUERY_KEYS.MISTAKES,
        QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.DAILY_TASK, QUERY_KEYS.LEARNING_ANALYSIS,
        [...QUERY_KEYS.PRACTICE_RUN, userId, runId]]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

