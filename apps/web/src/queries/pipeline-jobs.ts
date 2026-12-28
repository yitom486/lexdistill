import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { logger } from '@lexdistill/shared';
import { TextbookPipelineJobSnapshotSchema, type TextbookPipelineJobSnapshot } from '@lexdistill/protocol';
import type { TextbookPipelineSettings, TocEntry } from '@lexdistill/document-model';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  GatewayRequestError,
  isGatewayNoResponseError,
  mapGatewayTransportFailure,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import { sound } from '../utils/audio.js';
import { toast } from 'sonner';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { usePipelineJobStore } from '../stores/usePipelineJobStore.js';

function verifiedJob(payload: unknown, userId: string, jobId?: string, documentId?: string) {
  const result = TextbookPipelineJobSnapshotSchema.safeParse(payload);
  if (!result.success || !result.data.jobId || !result.data.documentId || result.data.userId !== userId
    || (jobId && result.data.jobId !== jobId) || (documentId && result.data.documentId !== documentId)) {
    throw new GatewayRequestError('无法核对当前档案的教材提炼任务。');
  }
  return result.data;
}

export interface StartPipelineJobVars extends Partial<TextbookPipelineSettings> {
  smartToken?: string;
  traceId?: string;
  documentId?: string;
  title: string;
  language?: string;
  filePath?: string;
  pdfBase64?: string;
  runtimeId?: string;
  model?: string;
  effort?: string;
  poolSize?: number;
  forceOverwrite?: boolean;
  tocEntries: Array<TocEntry & { sortOrder: number }>;
  lessonJobs?: Array<{
    lessonId: string;
    text: string;
    title?: string;
  }>;
}

async function fetchPdfGateway(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (e) {
    if (isGatewayNoResponseError(e)) {
      throw await mapGatewayTransportFailure(GATEWAY_BASE_URL, e);
    }
    throw e instanceof Error ? e : new Error('网络请求失败，请稍后重试');
  }
}

/**
 * 异步启动教材整书 AI 并发提炼任务（网关立即返回 202 与初始快照）。
 */
export async function requestStartPipelineJob(
  userId: string,
  vars: StartPipelineJobVars
): Promise<TextbookPipelineJobSnapshot> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-pipeline-jobs`;
  const res = await fetchPdfGateway(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vars),
    signal: AbortSignal.timeout(60_000),
  });
  const payload: unknown = await res.json().catch(() => null);
  if ((res.status !== 202 && !res.ok) || !payload) {
    throw new GatewayRequestError(
      readGatewayUserMessage(payload, `启动教材提炼流水线失败（HTTP ${res.status}）`),
      {
        code: readGatewayErrorCode(payload),
        details: readGatewayErrorDetails(payload),
      }
    );
  }
  return verifiedJob(payload, userId, undefined, vars.documentId);
}

/**
 * 中止指定的整书提炼任务。
 */
export async function requestCancelPipelineJob(
  userId: string,
  jobId: string
): Promise<TextbookPipelineJobSnapshot> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-pipeline-jobs/${encodeURIComponent(jobId)}/cancel`;
  const res = await fetchPdfGateway(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok || !payload) {
    throw new GatewayRequestError(
      readGatewayUserMessage(payload, `中止教材提炼任务失败（HTTP ${res.status}）`),
      {
        code: readGatewayErrorCode(payload),
        details: readGatewayErrorDetails(payload),
      }
    );
  }
  const snapshot = verifiedJob(payload, userId, jobId);
  if (snapshot.status === 'running') throw new GatewayRequestError('尚未确认提炼任务已停止。');
  return snapshot;
}

/**
 * 查询指定任务最新状态快照。
 */
export async function requestPipelineJob(
  userId: string,
  jobId: string
): Promise<TextbookPipelineJobSnapshot | null> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-pipeline-jobs/${encodeURIComponent(jobId)}`;
  const res = await fetchPdfGateway(url);
  if (res.status === 404) return null;
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok || !payload) {
    throw new GatewayRequestError(
      readGatewayUserMessage(payload, `获取任务状态失败（HTTP ${res.status}）`),
      {
        code: readGatewayErrorCode(payload),
        details: readGatewayErrorDetails(payload),
      }
    );
  }
  return verifiedJob(payload, userId, jobId);
}

export function useStartPipelineJobMutation(userId = DEFAULT_USER_ID) {
  const setActiveJob = usePipelineJobStore((s) => s.setActiveJob);
  const setActiveJobId = usePipelineJobStore((s) => s.setActiveJobId);
  return useMutation({
    mutationFn: (vars: StartPipelineJobVars) => requestStartPipelineJob(userId, vars),
    onSuccess: (snapshot) => {
      setActiveJobId(snapshot.jobId);
      setActiveJob(snapshot);
    },
    onError: (e) => {
      logger.debug('[useStartPipelineJobMutation] failed', e);
    },
  });
}

export function useCancelPipelineJobMutation(userId = DEFAULT_USER_ID) {
  const setActiveJob = usePipelineJobStore((s) => s.setActiveJob);
  return useMutation({
    mutationFn: (jobId: string) => requestCancelPipelineJob(userId, jobId),
    onSuccess: (snapshot) => {
      if (usePipelineJobStore.getState().activeJobId !== snapshot.jobId) return;
      setActiveJob(snapshot);
      if (snapshot.status === 'cancelled') toast.info(`已中止《${snapshot.title}》的提炼`);
      else if (snapshot.status === 'done') toast.info(`《${snapshot.title}》已提炼完成`);
      else toast.error(snapshot.error || '未确认停止，请核对任务状态。');
    },
    onError: (e) => {
      logger.debug('[useCancelPipelineJobMutation] failed', e);
      toast.error('中止任务失败，请重试');
    },
  });
}

/**
 * 全局 SSE 流式订阅 Hook：
 * 自动根据 Store 中的 activeJobId 连入网关推送通道，实时接收进度通知与任务状态变更。
 */
export function usePipelineJobSubscription(userId = DEFAULT_USER_ID) {
  const activeJobId = usePipelineJobStore((s) => s.activeJobId);
  const setActiveJob = usePipelineJobStore((s) => s.setActiveJob);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!activeJobId) return;

    let es: EventSource | null = null;
    let isDisposed = false;

    const current = () => !isDisposed && usePipelineJobStore.getState().activeJobId === activeJobId;
    let received = 0;
    const accept = (updated: TextbookPipelineJobSnapshot, initial = false) => {
      if (!current()) return;
      const active = usePipelineJobStore.getState().activeJob;
      const previous = active?.jobId === activeJobId && active.userId === userId ? active : undefined;
      if (previous && (previous.documentId !== updated.documentId || previous.startedAt !== updated.startedAt ||
        previous.totalLessons !== updated.totalLessons || previous.doneLessons > updated.doneLessons ||
        previous.successfulLessons > updated.successfulLessons || previous.failedLessons.length > updated.failedLessons.length)) return;
      const terminal = updated.status !== 'running';
      if (previous && previous.status !== 'running' && previous.status !== updated.status) return;
      received++;
      setActiveJob(updated);
      // The first stage follows creation of the outline. Model activity alone
      // does not change the saved chapters.
      if (initial || terminal || !previous || (!previous.currentStage && updated.currentStage)
        || previous.doneLessons !== updated.doneLessons || previous.successfulLessons !== updated.successfulLessons) {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
      }
      if (!terminal) return;
      es?.close();
      isDisposed = true;
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS });
      if (initial || previous?.status !== 'running') return;
      if (updated.status === 'done') {
        sound.playCorrect();
        toast.success(`教材《${updated.title}》目录内的 ${updated.successfulLessons} 个部分已保存`);
      } else if (updated.status === 'failed') {
        sound.playMistake();
        toast.error(`教材《${updated.title}》提炼失败：${updated.error || '部分课次提取异常'}`);
      } else if (updated.status === 'cancelled') {
        toast.info(`教材《${updated.title}》提炼已中止`);
      }
    };

    const refresh = async (initial: boolean) => {
      const before = received;
      try {
        const snapshot = await requestPipelineJob(userId, activeJobId);
        if (!current() || received !== before || !snapshot) return;
        accept(snapshot, initial);
        if (!initial || !current() || before === received) return;
        const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-pipeline-jobs/${encodeURIComponent(activeJobId)}/events`;
        es = new EventSource(url);
        const handleEvent = (event: MessageEvent) => {
          if (!current()) return;
          try {
            accept(verifiedJob(JSON.parse(event.data), userId, activeJobId));
          } catch (err) {
            logger.debug('[usePipelineJobSubscription] Invalid event', err);
          }
        };
        es.addEventListener('pipeline.progress', handleEvent);
        es.addEventListener('pipeline.snapshot', handleEvent);
        es.onerror = () => { if (current()) void refresh(false); };
      } catch (err) {
        if (current()) logger.debug('[usePipelineJobSubscription] Snapshot unavailable', err);
      }
    };
    void refresh(true);

    return () => {
      isDisposed = true;
      if (es) {
        es.close();
      }
    };
  }, [activeJobId, userId, setActiveJob, queryClient]);
}
