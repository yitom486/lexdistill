import { AcpChapterDriver, type ChapterConfig } from './chapter-driver.js';
import { TurnForgeClient } from '../turnforge/client.js';
import { probeCatalog, probeQuota } from '../turnforge/probe.js';
import type { HostOptions } from '../turnforge/process.js';
import { importTiming } from './import-timing.js';
import { runtimeHost, probePlugin, usesNative } from '../turnforge/plugins.js';
import { createRuntimeClient, sessionConfig } from './client.js';
import { DEFAULT_RUNTIME_REGISTRY, type AcpAgentQuota, type AcpClientCallbacks } from '@yitom/acp-client';
import { BusinessError } from '@lexdistill/shared';
import {
  DEFAULT_RUNTIME_ID,
  resolveAgentRuntimeId,
  toUpstreamAcpRuntimeId,
} from '../../runtime/router/runtime-catalog.js';
import { AcpAdapter } from '@lexdistill/agent-runtime';
import { fitsNativeInput } from './input-size.js';
import type { AgentAdapter, AcpAdapterOptions } from '@lexdistill/agent-runtime';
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
        rememberReadOnlyTool: tutorTools.some((name) => name === tool),
        sessionId,
        signal,
        mcpToolName: tool,
        toolCall: { title: tool },
        allowOptionId: 'allow_once',
      });
      return resolution.outcome === 'selected' && resolution.optionId === 'allow_once';
    }),
    ...(callbacks.onSessionEvent
      ? { onSessionEvent: callbacks.onSessionEvent as NonNullable<AcpClientCallbacks['onSessionEvent']> }
      : {}),
    onPermissionRequest: (payload) => {
      const options: unknown = payload.params['options'];
      const choices = Array.isArray(options) ? options : [];
      const grants = choices.filter((option) => option?.kind === 'allow_once');
      const id = grants[0]?.optionId;
      const unique =
        typeof id === 'string' &&
        id.trim() &&
        grants.length === 1 &&
        choices.filter((option) => option?.optionId === id).length === 1;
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
  private host?: HostOptions;
  private clientStarted = false;

  // Bound once by the private desktop bootstrap, before accepting any requests.
  attachNativeHost(executable: string, source: NodeJS.ProcessEnv = process.env) {
    if (this.shutdown.signal.aborted || this.host || this.clientStarted)
      throw new Error('桌面运行时已初始化。');
    const env = Object.fromEntries(
      Object.entries(source).filter(
        ([name]) => !/^(LEXDISTILL_|STUDY_STUDIO_|GATEWAY_PORT$|ACP_CUSTOM_PROVIDER_API_KEY$)/i.test(name),
      ),
    );
    this.host = { executable, cwd: this.deps.workspaceRoot ?? process.cwd(), env };
  }

  constructor(private readonly deps: AcpAdapterPoolDeps) {
    this.options = new RuntimeOptionsCache({
      nativeOptions: (id, model, signal) => {
        this.clientStarted = true;
        if (!this.host || !usesNative(id)) return;
        return runtimeHost(this.host, id).then(
          (host) => (host.plugin ? probePlugin(host, model, signal) : probeCatalog(host, model, signal)),
          (error) => ({
            models: [],
            efforts: [],
            error: error instanceof BusinessError ? error.userMessage : '运行时配置读取失败。',
          }),
        );
      },
      createClient: (id) =>
        (deps.createClient ?? createRuntimeClient)(id, deps.workspaceRoot ?? process.cwd()),
    });
  }

  private readonly imports = new Set<AcpAdapter>();

  /** A page group owns one ephemeral worker, in the importer’s empty directory. */
  createImageAdapter(cwd: string) {
    this.checkProvider(DEFAULT_RUNTIME_ID);
    const source = this.host;
    if (!source) return;
    this.clientStarted = true;
    const adapter = new AcpAdapter({
      ...sessionConfig,
      buildMcpServers: () => [],
      createClient: async (callbacks) =>
        new TurnForgeClient(
          {
            ...(await runtimeHost(source, DEFAULT_RUNTIME_ID)),
            cwd,
            requireImage: true,
          },
          callbacks,
        ),
    });
    this.imports.add(adapter);
    return {
      adapter,
      close: async () => {
        try {
          await adapter.shutdown('page group finished');
        } finally {
          this.imports.delete(adapter);
        }
      },
    };
  }

  private changingProvider = false;
  private readonly chapters = new Set<AcpChapterDriver>();
  private customChapters = 0;
  private readonly shutdown = new AbortController();
  private readonly starting = new Set<Promise<unknown>>();
  private closing?: Promise<void>;

  private track<T>(request: Promise<T>) {
    this.starting.add(request);
    return request.finally(() => this.starting.delete(request));
  }

  async openChapterDriver(config: ChapterConfig) {
    const id = resolveAgentRuntimeId(config.runtimeId);
    this.checkProvider(id);
    this.clientStarted = true;
    return this.track(this.startChapter(config, id));
  }

  private async startChapter(config: ChapterConfig, id: string) {
    const factory = this.deps.createClient ?? createRuntimeClient;
    if (id === 'custom') this.customChapters++;
    let driver: AcpChapterDriver;
    try {
      const host = this.host && usesNative(id) ? await runtimeHost(this.host, id) : undefined;
      this.shutdown.signal.throwIfAborted();
      driver = await AcpChapterDriver.open(config, factory, {
        ...(host ? { host: { ...host, cwd: config.cwd } } : {}),
        released: () => {
          this.chapters.delete(driver);
          if (id === 'custom') this.customChapters--;
        },
      });
    } catch (error) {
      if (id === 'custom') this.customChapters--;
      throw error;
    }
    // A close during the asynchronous SDK handshake still owns this driver.
    this.chapters.add(driver);
    this.shutdown.signal.throwIfAborted();
    return driver;
  }

  async changeProvider<T>(change: () => Promise<T>): Promise<T> {
    this.shutdown.signal.throwIfAborted();
    const owned = ['custom', 'large:custom']
      .map((key) => this.adapters.get(key))
      .filter((entry): entry is AcpAdapter => !!entry);
    if (
      this.changingProvider ||
      this.customChapters ||
      owned.some((adapter) => adapter.busy) ||
      this.options.probingProvider
    ) {
      throw new BusinessError(
        'E_PROVIDER_BUSY',
        '自定义供应商仍在使用，请在当前请求结束后重试。',
        'VALIDATION',
      );
    }
    this.changingProvider = true;
    this.invalidateProviderOptions();
    try {
      // Retire the shared client before changing the SDK's single provider slot.
      for (const adapter of owned) await adapter.shutdown('provider changed');
      this.adapters.delete('custom');
      this.adapters.delete('large:custom');
      return await change();
    } finally {
      this.changingProvider = false;
    }
  }

  private checkProvider(runtimeId: string) {
    if (this.shutdown.signal.aborted)
      throw new BusinessError('E_ACP_CLOSED', '运行时已关闭。', 'AGENT_RUNTIME');
    if (runtimeId === 'custom' && this.changingProvider) {
      throw new BusinessError('E_PROVIDER_BUSY', '正在更新自定义供应商，请稍后重试。', 'VALIDATION');
    }
  }

  invalidateProviderOptions() {
    this.options.invalidateProvider();
  }

  public get(runtimeId: string): AcpAdapter {
    return this.adapterFor(resolveAgentRuntimeId(runtimeId), false);
  }

  // Directory images can exceed the native wire's encoded limit. Select once,
  // before opening a session. Never resend after a runtime error.
  forBatch(runtimeId: string): AgentAdapter {
    const id = resolveAgentRuntimeId(runtimeId);
    const adapter = this.adapterFor(id, false);
    if (!this.host || !usesNative(id)) return adapter;
    return {
      id: adapter.id,
      name: adapter.name,
      resumeSession: () => adapter.resumeSession(),
      createSession: (options) => {
        this.checkProvider(id);
        const large = !!options.imageInput && !fitsNativeInput(options.imageInput);
        return this.adapterFor(id, large).createSession(options);
      },
    };
  }

  private adapterFor(normalized: string, large: boolean) {
    this.checkProvider(normalized);
    const key = large ? 'large:' + normalized : normalized;
    const existing = this.adapters.get(key);
    if (existing) return existing;
    const adapter = new AcpAdapter(
      this.baseOptions(normalized, (callbacks) => {
        if (!large && usesNative(normalized)) {
          this.clientStarted = true;
          if (this.host)
            return runtimeHost(this.host, normalized).then((host) => new TurnForgeClient(host, callbacks));
        }
        return (this.deps.createClient ?? createRuntimeClient)(
          normalized,
          this.deps.workspaceRoot ?? process.cwd(),
          acpCallbacks(callbacks, normalized),
        );
      }),
    );
    this.adapters.set(key, adapter);
    return adapter;
  }

  /**
   * 运行时真实选项（模型/思考深度列表，10 分钟缓存）。
   * 独立轻量探针客户端，用完即断，不占用池内温进程。
   * custom 没有独立模板：经 codex-native＋自定义 env 探针（与会话同链路），未配置直接回 error 不 spawn。
   */
  public getRuntimeOptions(
    runtimeId: string,
    opts?: { model?: string; signal?: AbortSignal },
  ): Promise<AgentRuntimeOptions> {
    const normalized = resolveAgentRuntimeId(runtimeId);
    this.checkProvider(normalized);
    const start = performance.now();
    return this.options.get(normalized, opts).finally(() => importTiming('options', start));
  }

  /** 运行时配额探针（无官方探针或查询失败返回 null，不伪造额度）。 */
  public async getRuntimeQuota(runtimeId: string, signal?: AbortSignal): Promise<AcpAgentQuota | null> {
    const normalized = resolveAgentRuntimeId(runtimeId);
    const lifetime = this.shutdown.signal;
    if (normalized === 'custom' || lifetime.aborted || signal?.aborted) return null;
    this.clientStarted = true;
    try {
      if (normalized === DEFAULT_RUNTIME_ID && this.host) {
        const stop = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
        return await this.track(runtimeHost(this.host, normalized).then((host) => probeQuota(host, stop)));
      }
      const plugin = DEFAULT_RUNTIME_REGISTRY.get(toUpstreamAcpRuntimeId(normalized));
      if (!plugin?.quota?.probeQuota) return null;
      return (await plugin.quota.probeQuota()) ?? null;
    } catch {
      return null;
    }
  }

  private baseOptions(runtimeId: string, createClient: AcpAdapterOptions['createClient']): AcpAdapterOptions {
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
      ...(runtimeId === DEFAULT_RUNTIME_ID || runtimeId === 'custom'
        ? {
            waitForMcpDiscovery: async (spec: unknown, signal?: AbortSignal) => {
              const token = this.specTokens.get(spec);
              const health = token && this.deps.bridge.getHealth(token);
              if (!health) throw new BusinessError('E_MCP_MISSING', '会话工具端点已失效。', 'AGENT_RUNTIME');
              try {
                await health.waitForDiscovery(0, signal ?? new AbortController().signal, 5_000);
              } catch {
                throw new BusinessError(
                  'E_MCP_DISCOVERY',
                  '原生运行时未在时限内发现会话工具，本轮未发送。',
                  'AGENT_RUNTIME',
                );
              }
            },
          }
        : {}),
      revokeMcpServer: (token) => {
        this.specTokens.forEach((value, key) => {
          if (value === token) this.specTokens.delete(key);
        });
        return this.deps.bridge.revokeAndDrain(token);
      },
    };
  }

  public closeAll(reason = 'pool closed'): Promise<void> {
    if (!this.closing) {
      this.closing = Promise.resolve().then(() => this.drain(reason));
      this.shutdown.abort();
    }
    return this.closing;
  }

  private async drain(reason: string) {
    const results = await Promise.allSettled([
      this.options.close(),
      ...Array.from(this.adapters.values(), (adapter) => adapter.shutdown(reason)),
      ...Array.from(this.imports, (adapter) => adapter.shutdown(reason)),
      Promise.allSettled(this.starting),
    ]);
    const chapters = await Promise.allSettled(
      Array.from(this.chapters, async (driver) => {
        const report = await driver.close();
        if (report.closeErrors.length) throw new Error('教材进程未确认释放。');
      }),
    );
    this.adapters.clear();
    this.specTokens.clear();
    const errors = [...results, ...chapters].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, '部分 ACP 运行时未确认释放。');
  }
}
