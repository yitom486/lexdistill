import { importTiming } from './import-timing.js';
import { createRuntimeClient, sessionConfig } from './client.js';
import {
  DEFAULT_RUNTIME_REGISTRY,
  type AcpAgentQuota,
  type AcpClientCallbacks,
} from '@yitom/acp-client';
import { BusinessError } from '@lexdistill/shared';
import { DEFAULT_RUNTIME_ID, resolveAgentRuntimeId, toUpstreamAcpRuntimeId } from '../../runtime/router/runtime-catalog.js';
import { AcpAdapter } from '@lexdistill/agent-runtime';
import type { AcpAdapterOptions } from '@lexdistill/agent-runtime';
import { tutorTools } from '../../runtime/context/question-turns.js';
import { nativeMcpCallbacks } from './native-mcp.js';
import { SESSION_MCP_SERVER_NAME, type SessionToolBridge } from '../../runtime/mcp/session-tool-bridge.js';
import { RuntimeOptionsCache, type AgentRuntimeOptions } from '../../runtime/router/runtime-options.js';

export interface AcpAdapterPoolDeps {
  bridge: SessionToolBridge;
  workspaceRoot?: string;
  createClient?: typeof createRuntimeClient;
}

type ClientCallbacks = Parameters<AcpAdapterOptions['createClient']>[0];

export function acpCallbacks(callbacks: ClientCallbacks, runtimeId?: string): AcpClientCallbacks {
  // SDK 同时会触发 onSessionEvent 与 onSessionUpdate；此处仅接结构化 onSessionEvent，避免流式文本重复吐出。
  return {
    ...nativeMcpCallbacks(runtimeId ?? '', async (sessionId, server, tool, signal) => {
      if (server !== SESSION_MCP_SERVER_NAME) return false;
      const resolution = await callbacks.onPermissionRequest({
        rememberReadOnlyTool: tutorTools.some(name => name === tool),
        sessionId, signal, mcpToolName: tool, toolCall: { title: tool }, allowOptionId: 'allow_once',
      });
      return resolution.outcome === 'selected' && resolution.optionId === 'allow_once';
    }),
    ...(callbacks.onSessionEvent
      ? { onSessionEvent: callbacks.onSessionEvent as NonNullable<AcpClientCallbacks['onSessionEvent']> }
      : {}),
    onPermissionRequest: payload => {
      const options: unknown = payload.params['options'];
      const choices = Array.isArray(options) ? options : [];
      const grants = choices.filter(option => option?.kind === 'allow_once');
      const id = grants[0]?.optionId;
      const unique = typeof id === 'string' && id.trim() && grants.length === 1 &&
        choices.filter(option => option?.optionId === id).length === 1;
      return callbacks.onPermissionRequest({ ...payload, allowOptionId: unique ? id : null });
    },
    onLog: callbacks.onLog,
    onStderrLine: callbacks.onStderrLine,
  };
}

export class AcpAdapterPool {
  private readonly adapters = new Map<string, AcpAdapter>();
  private readonly specTokens = new Map<unknown, string>();

  private readonly options: RuntimeOptionsCache;

  constructor(private readonly deps: AcpAdapterPoolDeps) {
    this.options = new RuntimeOptionsCache({
      createClient: id => (deps.createClient ?? createRuntimeClient)(id, deps.workspaceRoot ?? process.cwd()),
    });
  }

  invalidateProviderOptions() {
    this.options.invalidateProvider();
  }

  public get(runtimeId: string): AcpAdapter {
    const normalized = resolveAgentRuntimeId(runtimeId);
    const existing = this.adapters.get(normalized);
    if (existing) return existing;
    const adapter = new AcpAdapter(this.baseOptions(normalized, callbacks =>
      (this.deps.createClient ?? createRuntimeClient)(normalized, this.deps.workspaceRoot ?? process.cwd(), acpCallbacks(callbacks, normalized))));
    this.adapters.set(normalized, adapter);
    return adapter;
  }

  /**
   * 运行时真实选项（模型/思考深度列表，10 分钟缓存）。
   * 独立轻量探针客户端，用完即断，不占用池内温进程。
   * custom 没有独立模板：经 codex-native＋自定义 env 探针（与会话同链路），未配置直接回 error 不 spawn。
   */
  public getRuntimeOptions(runtimeId: string, opts?: { model?: string }): Promise<AgentRuntimeOptions> {
    const normalized = resolveAgentRuntimeId(runtimeId);
    const start = performance.now();
    return this.options.get(normalized, opts).finally(() => importTiming('options', start));
  }

  /** 运行时配额探针（无官方探针或查询失败返回 null，不伪造额度）。 */
  public async getRuntimeQuota(runtimeId: string): Promise<AcpAgentQuota | null> {
    const normalized = resolveAgentRuntimeId(runtimeId);
    if (normalized === 'custom') return null;
    try {
      const plugin = DEFAULT_RUNTIME_REGISTRY.get(toUpstreamAcpRuntimeId(normalized));
      if (!plugin?.quota?.probeQuota) return null;
      return (await plugin.quota.probeQuota()) ?? null;
    } catch {
      return null;
    }
  }

  private baseOptions(
    runtimeId: string,
    createClient: AcpAdapterOptions['createClient'],
  ): AcpAdapterOptions {
    return {
      createClient,
      ...sessionConfig,
      buildMcpServers: (tools, context) => {
        if (tools.length === 0) return [];
        const created = this.deps.bridge.create(
          context?.userId ?? 'unknown',
          context?.sessionId ?? 'unknown',
          tools,
          { codeMode: context?.codeMode, discoverTools: context?.discoverTools },
        );
        this.specTokens.set(created.spec, created.token);
        return [created.spec];
      },
      isGatewayCodemodeActive: (spec) => {
        const token = this.specTokens.get(spec);
        return token ? this.deps.bridge.isCodemodeEnabled(token) : false;
      },
      canRequestMcpTool: (token, name) => this.deps.bridge.canRequestTool(token, name),
      resolveMcpToken: (spec) => this.specTokens.get(spec),
      resolveMcpHealth: (spec) => {
        const token = this.specTokens.get(spec);
        return token ? this.deps.bridge.getHealth(token) : undefined;
      },
      ...(runtimeId === DEFAULT_RUNTIME_ID || runtimeId === 'custom' ? {
        waitForMcpDiscovery: async (spec: unknown) => {
          const token = this.specTokens.get(spec);
          const health = token && this.deps.bridge.getHealth(token);
          if (!health) throw new BusinessError('E_MCP_MISSING', '会话工具端点已失效。', 'AGENT_RUNTIME');
          try {
            await health.waitForDiscovery(0, new AbortController().signal, 5_000);
          } catch {
            throw new BusinessError('E_MCP_DISCOVERY', '原生运行时未在时限内发现会话工具，本轮未发送。', 'AGENT_RUNTIME');
          }
        },
      } : {}),
      revokeMcpServer: (token) => {
        this.specTokens.forEach((value, key) => { if (value === token) this.specTokens.delete(key); });
        return this.deps.bridge.revokeAndDrain(token);
      },
    };
  }

  public async closeAll(reason = 'pool closed'): Promise<void> {
    const results = await Promise.allSettled([this.options.close(), ...Array.from(this.adapters.values(), adapter => adapter.shutdown(reason))]);
    this.adapters.clear();
    this.specTokens.clear();
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, '部分 ACP 运行时未确认释放。');
  }
}
