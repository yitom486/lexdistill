import { useEffect } from 'react';
import { z } from 'zod';
import { AbandonChapterSchema, PendingChapterSchema, type PendingChapter } from '@lexdistill/document-model';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImportEventSchema, ImportEventPageSchema, SavedTextbookContentSchema, type ImportEvent } from '@lexdistill/document-model';
import { DEFAULT_USER_ID } from './query-keys.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { GatewayRequestError, readGatewayUserMessage } from '../lib/gateway-error.js';

import { usesLocalReview } from '../platform/local-review.js';
import { textbookRequest } from '../platform/textbook-request.js';
import { validSummary, localImportEvents, localImportDetail, localPendingChapters } from '../platform/import-history.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { readChapter } from '../platform/textbooks.js';

export interface ImportMonitorData { events: ImportEvent[]; cursor: number; fileCursor?: number; warning?: string }
const monitorKey = (userId: string, traceId: string) => ['textbook-import-monitor', userId, traceId];
const endpoint = (userId: string, traceId: string) => `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-imports/${encodeURIComponent(traceId)}`;
async function request(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new GatewayRequestError(readGatewayUserMessage(payload, '教材请求处理失败，请核对后重试'));
  return payload;
}
export async function requestImportMonitor(userId: string, traceId: string, signal?: AbortSignal, cached?: ImportMonitorData): Promise<ImportMonitorData> {
  if (usesLocalReview(userId)) {
    const local = await localImportEvents(traceId, signal, cached);
    if (local) return local;
  }
  const events: ImportEvent[] = [];
  let cursor = 0, warning: string | undefined;
  while (true) {
    const page = ImportEventPageSchema.safeParse(await request(`${endpoint(userId, traceId)}?after=${cursor}`));
    if (!page.success || page.data.events.some(row => row.userId !== userId || row.traceId !== traceId)) throw new GatewayRequestError('导入监视记录格式不完整，请重试');
    events.push(...page.data.events); warning = page.data.warning;
    if (page.data.cursor <= cursor || page.data.events.length < 200) return { events, cursor: page.data.cursor, ...(warning ? { warning } : {}) };
    cursor = page.data.cursor;
  }
}
function readMonitorWarning(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return;
  try {
    const parsed = z.object({ warning: z.string().trim().min(1) }).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.warning : undefined;
  } catch {
    return undefined;
  }
}

export function useImportMonitorQuery(userId: string, traceId: string, enabled: boolean) {
  const client = useQueryClient();
  const local = usesLocalReview(userId);
  const key = monitorKey(userId, traceId);
  const query = useQuery({
    queryKey: key, ...(local && curriculumOptions), enabled, staleTime: 0, refetchInterval: enabled ? 1000 : false,
    queryFn: async ({ signal }) => {
      const cached = client.getQueryData<ImportMonitorData>(key);
      const data = await requestImportMonitor(userId, traceId, signal, cached);
      // The sidecar reports failed telemetry writes via SSE, independently of the file.
      const current = client.getQueryData<ImportMonitorData>(key);
      if (local && current?.warning && !data.warning) data.warning = current.warning;
      // A page walk stops at its original high-water mark. Keep events delivered
      // by the live stream while those pages were being read.
      const cutoff = Math.max(data.cursor, current?.fileCursor ?? 0);
      if (current && current.cursor > cutoff) {
        const tail = current.events.filter(row => row.sequence > cutoff);
        return { ...data, events: [...data.events, ...tail], cursor: current.cursor };
      }
      return data;
    },
  });
  const ready = query.isSuccess;
  useEffect(() => {
    if (!enabled || !ready || typeof EventSource === 'undefined') return;
    const cursor = client.getQueryData<ImportMonitorData>(monitorKey(userId, traceId))?.cursor ?? 0;
    const stream = new EventSource(`${endpoint(userId, traceId)}/events?after=${cursor}`);
    stream.addEventListener('monitor.event', event => {
      try {
        const parsed = ImportEventSchema.safeParse(JSON.parse((event as MessageEvent<string>).data));
        if (!parsed.success || parsed.data.userId !== userId || parsed.data.traceId !== traceId ||
            (local && !validSummary(parsed.data))) return;
        client.setQueryData<ImportMonitorData>(monitorKey(userId, traceId), current => {
          const row = parsed.data;
          if (!current || row.sequence > current.cursor) {
            return { ...current, events: [...(current?.events ?? []), row], cursor: row.sequence };
          }
          if (current.fileCursor && row.sequence <= current.fileCursor) return current;
          const events = current.events.slice();
          const index = events.findIndex(item => item.sequence >= row.sequence);
          if (index < 0) events.push(row);
          else events.splice(index, events[index]?.sequence === row.sequence ? 1 : 0, row);
          return { ...current, events };
        });
      } catch { void client.invalidateQueries({ queryKey: monitorKey(userId, traceId) }); }
    });
    stream.addEventListener('monitor.warning', event => {
      if (local) {
        const warning = readMonitorWarning((event as MessageEvent<unknown>).data);
        if (warning) {
          client.setQueryData<ImportMonitorData>(monitorKey(userId, traceId), data => data && { ...data, warning });
        }
      }
      void client.invalidateQueries({ queryKey: monitorKey(userId, traceId), exact: true });
    });
    stream.onerror = () => { void client.invalidateQueries({ queryKey: monitorKey(userId, traceId) }); };
    return () => stream.close();
  }, [enabled, ready, userId, traceId, client, local]);
  return query;
}
export function useImportEventDetail(userId: string, traceId: string, sequence: number, enabled: boolean, expected?: ImportEvent) {
  const local = usesLocalReview(userId);
  return useQuery({
    queryKey: [...monitorKey(userId, traceId), 'detail', sequence, expected?.documentId, expected?.jobId, expected?.nodeId],
    ...(local && { ...curriculumOptions, gcTime: 0 }), enabled, staleTime: Infinity,
    queryFn: async () => {
      const saved = local ? await localImportDetail(traceId, sequence) : null;
      const data = saved ?? ImportEventSchema.parse(await request(`${endpoint(userId, traceId)}/details/${sequence}`));
      if (data.userId !== userId || data.traceId !== traceId || data.sequence !== sequence ||
          (expected && (expected.documentId !== data.documentId || expected.jobId !== data.jobId ||
            expected.nodeId !== data.nodeId || expected.name !== data.name || expected.category !== data.category))) {
        throw new GatewayRequestError('交互详情与本次记录不符，请刷新记录');
      }
      return data;
    },
  });
}
export function useSavedTextbookContent(userId: string, documentId: string, nodeId: string, enabled: boolean) {
  const local = usesLocalReview(userId);
  return useQuery({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: ['textbook-saved-content', userId, documentId, nodeId], enabled, staleTime: 0,
    queryFn: async () => {
      if (local) {
        const snapshot = await textbookRequest({ kind: 'chapter', documentId, nodeId });
        try {
          return readChapter(snapshot, documentId, nodeId);
        } catch {
          throw new GatewayRequestError('教材保存结果与当前章节不符或格式不完整，请重新查询');
        }
      }
      const parsed = SavedTextbookContentSchema.safeParse(await request(`${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-saved/${encodeURIComponent(documentId)}/${encodeURIComponent(nodeId)}`));
      if (!parsed.success) throw new GatewayRequestError('教材保存结果格式不完整，请重新查询');
      return parsed.data;
    },
  });
}

const pendingPage = z.object({ requests: z.array(PendingChapterSchema), active: z.boolean() });
export function usePendingChapters(documentId: string | undefined, userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  const client = useQueryClient();
  const queryKey = ['textbook-pending', userId, documentId];
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-pending/${encodeURIComponent(documentId ?? '')}`;
  const query = useQuery({
    queryKey, enabled: !!documentId, staleTime: 0,
    ...(local && { retry: false }),
    queryFn: async () => {
      if (!local) return pendingPage.parse(await request(url));
      if (!documentId) throw new GatewayRequestError('请选择要核对的教材');
      const requests = await localPendingChapters(documentId);
      // Only the running sidecar knows whether it is safe to offer abandonment.
      const { active } = z.object({ active: z.boolean() }).strict().parse(await request(url + '/active'));
      return { requests, active };
    },
    refetchInterval: q => q.state.data?.active ? 2000 : false,
  });
  const abandon = useMutation({
    retry: false,
    mutationFn: async ({ taskId, chapterId, attemptId }: PendingChapter) => {
      if (!query.isSuccess || query.data.active ||
          !query.data.requests.some(r => r.chapterId === chapterId && r.taskId === taskId && r.attemptId === attemptId)) {
        throw new GatewayRequestError('任务状态已变化，请先重新核对章节');
      }
      const body = AbandonChapterSchema.parse({ taskId, chapterId, attemptId, acceptDuplicateCost: true });
      const response = await request(url + '/abandon', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      z.object({ abandoned: z.literal(true) }).parse(response);
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  return { query, abandon };
}
