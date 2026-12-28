import { audioSupport, type AudioPromptSupport } from '@lexdistill/shared';
import {
  AgentProviderPublicSchema,
  AgentModelOptionsSchema,
  AgentQueueEntrySchema,
  AgentQuotaPublicSchema,
  AgentRuntimePublicSchema,
  AgentSessionListSchema,
} from '@lexdistill/protocol';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { z } from 'zod';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';

export const AGENT_QUERY_KEYS = {
  STATUS: ['agent', 'status'] as const,
  SESSIONS: ['agent', 'sessions'] as const,
  SESSION_ITEMS: ['agent', 'sessionItems'] as const,
  QUEUE: ['agent', 'queue'] as const,
  RUNTIMES: ['agent', 'runtimes'] as const,
  RUNTIME_OPTIONS: ['agent', 'runtime-options'] as const,
  RUNTIME_QUOTA: ['agent', 'runtime-quota'] as const,
  PROVIDER: ['agent', 'provider'] as const,
};

type AgentInvalidateListener = (event: { kind: 'queue'; sessionId?: string }) => void;

const agentInvalidateListeners = new Set<AgentInvalidateListener>();

/** GatewayClient 收到旁路通知时调用 */
export function emitAgentInvalidate(event: { kind: 'queue'; sessionId?: string }): void {
  for (const listener of agentInvalidateListeners) {
    listener(event);
  }
}

/** 订阅 Agent 旁路失效（queue/changed） */
export function useAgentRealtimeInvalidation(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const listener: AgentInvalidateListener = (event) => {
      if (event.kind === 'queue') {
        if (event.sessionId) {
          void qc.invalidateQueries({
            queryKey: [...AGENT_QUERY_KEYS.QUEUE, event.sessionId],
          });
        } else {
          void qc.invalidateQueries({ queryKey: AGENT_QUERY_KEYS.QUEUE });
        }
        return;
      }
    };
    agentInvalidateListeners.add(listener);
    return () => {
      agentInvalidateListeners.delete(listener);
    };
  }, [qc]);
}

export interface AgentStatusDto {
  available: boolean;
  message: string;
}

export interface AgentSessionDto {
  id: string;
  preview: string;
  name: string | null;
  createdAt: number;
  updatedAt: number;
  ephemeral: boolean;
}

const transcriptSchema = z.object({
  items: z.array(
    z.object({
      turnId: z.string().min(1),
      type: z.enum(['user_message', 'assistant_message']),
      text: z.string(),
      createdAt: z.number().int().positive().max(8_640_000_000_000_000).optional(),
    })
  ),
});

export interface AgentQueuedSubmissionDto {
  id: string;
  text: string;
  clientUserMessageId: string;
}

/**
 * Current runtime readiness exposed without provider-specific account details.
 *
 * `refetchInterval`：面板打开时由调用方给轮询间隔。默认不轮询时，运行时就绪状态
 * 只在回合结束后刷新一次，空闲期运行时掉线界面不会变——这正是「状态不更新」的来源。
 */
export function useAgentStatusQuery(options: { refetchInterval?: number | false } = {}) {
  return useQuery<AgentStatusDto>({
    queryKey: AGENT_QUERY_KEYS.STATUS,
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/status`);
      if (!res.ok) {
        return {
          available: false,
          message:
            res.status === 404
              ? `Gateway（${GATEWAY_BASE_URL}）缺少 /api/agent/status 路由（HTTP 404）；请更新并重启 Gateway。`
              : `Agent 状态查询失败：Gateway 返回 HTTP ${res.status}（${GATEWAY_BASE_URL}）。`,
        };
      }
      return z.object({ available: z.boolean(), message: z.string() }).parse(await res.json());
    },
    staleTime: 1000 * 30,
    refetchInterval: options.refetchInterval ?? false,
    retry: 1,
  });
}

/** Persistent Agent sessions. */
export function useAgentSessionsQuery(enabled = true) {
  return useQuery<{ sessions: AgentSessionDto[]; nextCursor: string | null }>({
    queryKey: AGENT_QUERY_KEYS.SESSIONS,
    enabled,
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/sessions?limit=40`);
      if (!res.ok) throw new Error('无法读取会话列表，请重试。');
      return AgentSessionListSchema.parse(await res.json());
    },
    staleTime: 1000 * 15,
    retry: 1,
  });
}

/** 回放来自本机台账，不要求模型在线。中止切换前的请求，不把坏响应当成空会话。 */
export function useAgentSessionItemsQuery(sessionId: string | null) {
  return useQuery({
    queryKey: [...AGENT_QUERY_KEYS.SESSION_ITEMS, sessionId],
    enabled: Boolean(sessionId),
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!sessionId) throw new Error('未选择会话');
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/sessions/${encodeURIComponent(sessionId)}/items?limit=100`,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }
      );
      if (!res.ok) throw new Error(`读取会话失败（${res.status}）`);
      return transcriptSchema.parse(await res.json()).items;
    },
  });
}

export function useArchiveAgentSessionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string) => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/sessions/${encodeURIComponent(sessionId)}/archive`,
        { method: 'POST' }
      );
      if (!res.ok) throw new Error('归档会话失败');
      return sessionId;
    },
    onSuccess: (id) => {
      qc.removeQueries({ queryKey: [...AGENT_QUERY_KEYS.SESSION_ITEMS, id] });
      qc.removeQueries({ queryKey: [...AGENT_QUERY_KEYS.QUEUE, id] });
      void qc.invalidateQueries({ queryKey: AGENT_QUERY_KEYS.SESSIONS });
    },
  });
}

export function useAgentQueueQuery(sessionId: string | null, enabled = true) {
  return useQuery<AgentQueuedSubmissionDto[]>({
    queryKey: [...AGENT_QUERY_KEYS.QUEUE, sessionId],
    enabled: Boolean(sessionId) && enabled,
    queryFn: async () => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/sessions/${encodeURIComponent(sessionId!)}/queue`
      );
      if (!res.ok) throw new Error('无法读取待发队列，请重试。');
      return z.object({ items: AgentQueueEntrySchema.array().max(20) }).parse(await res.json()).items;
    },
    staleTime: 5_000,
    refetchInterval: enabled ? 30_000 : false,
    retry: 1,
  });
}

export function useQueueAgentMessageMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { sessionId: string; message: string }) => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/sessions/${encodeURIComponent(input.sessionId)}/queue`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: input.message }),
        }
      );
      if (!res.ok) throw new Error('加入队列失败');
      return AgentQueueEntrySchema.parse(await res.json());
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({
        queryKey: [...AGENT_QUERY_KEYS.QUEUE, vars.sessionId],
      });
    },
  });
}

export function useDeleteAgentQueueItemMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { sessionId: string; queuedId: string }) => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/sessions/${encodeURIComponent(input.sessionId)}/queue/${encodeURIComponent(input.queuedId)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error('删除队列项失败');
      return input;
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({
        queryKey: [...AGENT_QUERY_KEYS.QUEUE, vars.sessionId],
      });
    },
  });
}

const runtimeStatus = AgentRuntimePublicSchema.extend({
  capabilities: AgentRuntimePublicSchema.shape.capabilities.partial().optional(),
});
export type AgentRuntimeStatusDto = z.infer<typeof runtimeStatus>;

export function useAgentRuntimesQuery(enabled = true) {
  return useQuery<AgentRuntimeStatusDto[]>({
    queryKey: [...AGENT_QUERY_KEYS.RUNTIMES] as const,
    enabled,
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/runtimes`);
      if (!res.ok) throw new Error('无法读取运行时列表，请重试。');
      return z.object({ runtimes: runtimeStatus.array() }).parse(await res.json()).runtimes;
    },
    staleTime: 1000 * 60 * 5,
    retry: 1,
  });
}

export interface AgentRuntimeOptionsDto {
  audioPromptSupport?: AudioPromptSupport;
  models: Array<{ value: string; label: string }>;
  efforts: string[];
  error?: string;
}

export type AgentRuntimeQuotaDto = z.infer<typeof AgentQuotaPublicSchema>;
export type AgentQuotaWindowDto = NonNullable<AgentRuntimeQuotaDto['primaryWindow']>;

/** 运行时配额查询（默认关闭，需面板显式开启后按需拉取）。 */
export function useAgentRuntimeQuotaQuery(runtimeId: string, enabled = false) {
  return useQuery<AgentRuntimeQuotaDto | null>({
    queryKey: [...AGENT_QUERY_KEYS.RUNTIME_QUOTA, runtimeId] as const,
    enabled: enabled && !!runtimeId,
    queryFn: async () => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/agent/runtimes/${encodeURIComponent(runtimeId)}/quota`
      );
      if (!res.ok) throw new Error('无法读取运行时额度。');
      return z
        .object({
          runtimeId: z.literal(runtimeId),
          quota: AgentQuotaPublicSchema.extend({ runtimeId: z.literal(runtimeId) }).nullable(),
        })
        .parse(await res.json()).quota;
    },
    staleTime: 30_000,
    retry: 0,
  });
}

/** 运行时真实选项（模型/思考深度；按模型级联：档位表随模型变，model 变化即重拉）。 */
export function useAgentRuntimeOptionsQuery(runtimeId: string, enabled = true, model?: string) {
  const scopedModel = model?.trim() || '';
  return useQuery<AgentRuntimeOptionsDto>({
    queryKey: [...AGENT_QUERY_KEYS.RUNTIME_OPTIONS, runtimeId, scopedModel] as const,
    enabled: enabled && !!runtimeId,
    queryFn: async () => {
      const url = `${GATEWAY_BASE_URL}/api/agent/runtimes/${encodeURIComponent(runtimeId)}/options${scopedModel ? `?model=${encodeURIComponent(scopedModel)}` : ''}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('无法读取运行时模型选项。');
      const parsed = AgentModelOptionsSchema.safeParse(await res.json());
      if (!parsed.success) throw new Error('运行时模型选项格式异常。');
      const data = parsed.data;
      return {
        audioPromptSupport: audioSupport(data.audioPromptSupport),
        models: data.models,
        efforts: data.efforts,
        ...(typeof data.error === 'string' ? { error: data.error } : {}),
      };
    },
    staleTime: 1000 * 60 * 10,
    retry: 1,
  });
}

export type AgentProviderStatusDto = z.infer<typeof AgentProviderPublicSchema>;

export interface AgentProviderSaveInput {
  name?: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  wireApi: 'responses';
}

async function readProviderResponse(res: Response): Promise<AgentProviderStatusDto> {
  const data = (await res.json().catch(() => ({}))) as {
    provider?: AgentProviderStatusDto;
    error?: { userMessage?: string };
  };
  if (!res.ok || !data.provider) {
    throw new Error(data.error?.userMessage || '供应商保存失败，请检查地址/模型/Key');
  }
  return AgentProviderPublicSchema.parse(data.provider);
}

async function refreshProvider(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: AGENT_QUERY_KEYS.PROVIDER }),
    client.invalidateQueries({ queryKey: AGENT_QUERY_KEYS.RUNTIMES }),
    client.resetQueries({ queryKey: [...AGENT_QUERY_KEYS.RUNTIME_OPTIONS, 'custom'] }),
    client.resetQueries({ queryKey: [...AGENT_QUERY_KEYS.RUNTIME_QUOTA, 'custom'] }),
  ]);
}

export function useAgentProviderQuery(enabled = true) {
  return useQuery<AgentProviderStatusDto>({
    queryKey: AGENT_QUERY_KEYS.PROVIDER,
    enabled,
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/provider`);
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? '暂时无法读取供应商配置。');
      }
      const data = (await res.json().catch(() => ({}))) as {
        provider?: AgentProviderStatusDto;
      };
      if (!data.provider) throw new Error('供应商配置返回格式异常。');
      return AgentProviderPublicSchema.parse(data.provider);
    },
    staleTime: 1000 * 60 * 5,
    retry: 1,
  });
}

export function useSaveAgentProviderMutation() {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: AgentProviderSaveInput) => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/provider`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return readProviderResponse(res);
    },
    onSuccess: () => refreshProvider(client),
  });
}

export function useDeleteAgentProviderMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/agent/provider`, { method: 'DELETE' });
      if (!res.ok) throw new Error('供应商删除失败，请重试');
    },
    onSuccess: () => refreshProvider(client),
  });
}
