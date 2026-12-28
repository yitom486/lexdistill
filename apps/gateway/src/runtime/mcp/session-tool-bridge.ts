import { createHash, randomUUID } from 'node:crypto';
import { context as otelContext, ROOT_CONTEXT, SpanStatusCode, type Context } from '@opentelemetry/api';
import { z } from 'zod';
import { createDiscovery, discoveryNames, readCodeHelp } from './tool-discovery.js';
import type { TurnActions } from './turn-actions.js';
import { toolInput, toolObject } from '../../infrastructure/mcp/tool-input.js';
import { createMcpHandler, isLegacyRequest, type McpHttpHandler, McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { McpConnectionHealth } from '@yitom/acp-client';
import type { ToolDefinition } from '@lexdistill/tool-core';
import { BusinessError, err, type Result } from '@lexdistill/shared';
import type { TelemetryRuntime } from '../../infrastructure/telemetry/otel-runtime.js';
import {
  createSessionCodemodeRunner,
  DEFAULT_CODEMODE_MIN_TOOLS,
  normalizeSessionCodeMode,
  shouldEnableSessionCodemode,
  type SessionCodeMode,
  type SessionCodemodeOptions,
} from './session-codemode.js';

/**
 * 会话级工具 MCP 桥（ACP 多运行时底座；教材 textbook-mcp-server 的会话版）。
 *
 * - 每个网关会话一个 token 端点，只挂载本轮解析出的工具子集（最小暴露）；
 * - ACP `session/new|resume|load` 全程携带同一 spec（resume 带工具，旧线程冻结问题不存在）；
 * - 执行走调用方注入的 registry.execute（含 zod 校验与异常翻译），与 in-process 同口径；
 * - token 30 分钟无复用即 sweep，会话 detach/close 即 revoke；未知 token 404。
 */
export interface SessionToolCallContext {
  userId: string;
  sessionId: string;
  referenceOnly?: boolean;
  callId?: string;
  signal?: AbortSignal;
}

export interface SessionToolBridgeDeps {
  coach?: { actions: () => ToolDefinition[]; turns: TurnActions };
  execute: (
    toolName: string,
    args: unknown,
    context: SessionToolCallContext,
  ) => Promise<Result<unknown, BusinessError>>;
  /** 网关对外基址（如 http://127.0.0.1:60619），由启动层在 listen 后绑定。 */
  resolveBaseUrl: () => string;
  /** 可选 OpenTelemetry 运行时（用于记录 mcp.tool_call 子 Span） */
  telemetry?: TelemetryRuntime | undefined;
  /** Pi Code Mode 默认策略（默认 'auto'：toolCount >= codeModeMinTools 时启用） */
  codeMode?: SessionCodeMode | undefined;
  /** 'auto' 策略自动启用 Code Mode 的最小工具数（默认 4，即超过 3 个工具启用） */
  codeModeMinTools?: number | undefined;
  /** Code Mode 沙盒执行限额覆写（单测/调度用） */
  codemodeOptions?: SessionCodemodeOptions | undefined;
}

/** 桥工具调用记录（批处理收割用：ACP 工具直调 MCP，宿主经此取回参数与结果）。 */
export interface SessionToolCallRecord {
  toolName: string;
  args: unknown;
  ok: boolean;
  /** 成功=结果 JSON（截断），失败=可读错误 */
  result?: string;
  at: number;
}

const MAX_RECORDS_PER_TOKEN = 200;
const MAX_RECORD_JSON_CHARS = 4000;

function clipRecordJson(value: unknown): string {
  try {
    const text = JSON.stringify(value) ?? '';
    return text.length > MAX_RECORD_JSON_CHARS ? `${text.slice(0, MAX_RECORD_JSON_CHARS)}…` : text;
  } catch {
    return String(value);
  }
}

export const SESSION_MCP_SERVER_NAME = 'lexdistill-session';

export interface SessionMcpServerSpec {
  name: string;
  type: 'http';
  url: string;
  headers: Array<{ name: string; value: string }>;
}

interface BridgeEntry {
  pending: Set<Promise<unknown>>;
  revoked: AbortController;
  scoped: Map<string, ToolDefinition>;
  modern: McpHttpHandler;
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  health: McpConnectionHealth;
  codemodeEnabled: boolean;
  disposeCodemode?: (() => Promise<void>) | undefined;
  createdAt: number;
  approvalTools: Set<string>;
}

function sessionTransport(health: McpConnectionHealth) {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  transport.onclose = () => health.closed(transport);
  return transport;
}

async function isToolsListRequest(req: Request): Promise<boolean> {
  if (req.method !== 'POST') return false;
  try {
    const body = await req.clone().json();
    if (Array.isArray(body)) {
      return body.some(item => item && typeof item === 'object' && (item as Record<string, unknown>)['method'] === 'tools/list');
    }
    return Boolean(body && typeof body === 'object' && (body as Record<string, unknown>)['method'] === 'tools/list');
  } catch {
    return false;
  }
}

// The CLI may send DELETE after local revocation. Never retain credentials or reopen the bridge.
function releaseKey(token: string, sessionId: string): string {
  return createHash('sha256').update(token).update('\0').update(sessionId).digest('hex');
}

const BRIDGE_TTL_MS = 30 * 60 * 1000;
// A native CLI may release its HTTP connection over a minute after a turn is stopped.
const DELETE_RECEIPT_TTL_MS = 120_000;

export class SessionToolBridge {
  private readonly released = new Map<string, number>();
  private readonly entries = new Map<string, BridgeEntry & SessionToolCallContext>();
  private readonly records = new Map<string, SessionToolCallRecord[]>();

  private readonly turnContexts = new Map<string, Context>();

  constructor(private readonly deps: SessionToolBridgeDeps) {}

  async traceTurn<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const telemetry = this.deps.telemetry;
    if (!telemetry || this.turnContexts.has(sessionId)) return run();
    return otelContext.with(ROOT_CONTEXT, () => telemetry.withAgentSpan('ws.turn', async span => {
      const parent = otelContext.active();
      this.turnContexts.set(sessionId, parent);
      try {
        const result = await run();
        const response = result as { ok?: boolean; value?: { payload?: { status?: string; failure?: unknown } } };
        const payload = response?.value?.payload;
        const interrupted = payload?.status === 'INTERRUPTED';
        const failed = !interrupted && (response?.ok === false || payload?.status === 'FAILED' || !!payload?.failure);
        span.setAttribute('turn.result', interrupted ? 'interrupted' : failed ? 'failed' : 'completed');
        if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
        return result;
      } finally {
        if (this.turnContexts.get(sessionId) === parent) this.turnContexts.delete(sessionId);
      }
    }));
  }

  private async invokeTool(
    token: string,
    toolName: string,
    args: unknown,
    context: SessionToolCallContext,
    action = false,
  ): Promise<Result<unknown, BusinessError>> {
    const entry = this.entries.get(token);
    if (!entry) return err(new BusinessError('E_TOOL_REVOKED', '工具授权已撤销。', 'VALIDATION'));
    const input = z.record(z.unknown()).safeParse(args);
    if (!input.success || (Object.hasOwn(input.data, 'userId') && input.data['userId'] !== context.userId)) {
      return err(new BusinessError('E_TOOL_INPUT', '工具参数或用户身份无效。', 'VALIDATION'));
    }
    const tool = entry.scoped.get(toolName);
    if (!tool || (context.referenceOnly && 'tts' in input.data)) {
      return err(new BusinessError('E_TOOL_SCOPE', '工具或参数不在会话范围内。', 'VALIDATION'));
    }
    if ('userId' in toolObject(tool.schema).shape) input.data['userId'] = context.userId;
    if (!tool.schema.safeParse(input.data).success) {
      return err(new BusinessError('E_TOOL_INPUT', '参数无效，请用 tools.describe 核对。', 'VALIDATION'));
    }
    const pending = this.executeTool(token, toolName, input.data, context, action ? tool : undefined, entry.revoked.signal);
    entry.pending.add(pending);
    try { return await pending; }
    finally { entry.pending.delete(pending); }
  }

  private async executeTool(token: string, toolName: string, args: unknown, context: SessionToolCallContext,
    action: ToolDefinition | undefined, revoked: AbortSignal) {
    const execute = (signal?: AbortSignal) => this.deps.execute(toolName, args, signal ? { ...context, signal } : context);
    const executeTool = () => action
      ? this.deps.coach!.turns.run(context.sessionId, action, args, revoked, execute)
      : execute();
    const res = this.deps.telemetry
      ? await this.deps.telemetry.withAgentSpan('mcp.tool_call', async span => {
          const outcome = await executeTool();
          span.setAttribute('mcp.tool.ok', outcome.ok);
          if (!outcome.ok) span.setStatus({ code: SpanStatusCode.ERROR });
          return outcome;
        })
      : await executeTool();
    if (!this.entries.has(token)) return res;
    const record: SessionToolCallRecord = res.ok
      ? { toolName, args, ok: true, result: clipRecordJson(res.value), at: Date.now() }
      : {
        toolName,
        args,
        ok: false,
        result: res.error instanceof BusinessError ? res.error.userMessage : String(res.error),
        at: Date.now(),
      };
    const list = this.records.get(token) ?? [];
    list.push(record);
    while (list.length > MAX_RECORDS_PER_TOKEN) list.shift();
    this.records.set(token, list);
    return res;
  }

  public create(
    userId: string,
    sessionId: string,
    tools: ToolDefinition[],
    options?: { discoverTools?: boolean | undefined; codeMode?: SessionCodeMode | undefined },
  ): { token: string; spec: SessionMcpServerSpec; health: McpConnectionHealth; codemodeEnabled: boolean } {
    const token = `st-${randomUUID()}`;
    const makeServer = () => new McpServer({ name: 'lexdistill-session-tools', version: '1.0.0' });
    let register: (target: McpServer) => void;
    const health = new McpConnectionHealth();
    const actions = options?.discoverTools ? this.deps.coach?.actions() : undefined;
    if (options?.discoverTools && !actions) throw new Error('Missing coach action binding');
    const context: SessionToolCallContext = { userId, sessionId, ...(actions ? { referenceOnly: true } : {}) };
    const effectiveMode: SessionCodeMode =
      options?.codeMode
      ?? this.deps.codeMode
      ?? normalizeSessionCodeMode(process.env['LEXDISTILL_CODEMODE'])
      ?? 'auto';
    const minTools = this.deps.codeModeMinTools ?? DEFAULT_CODEMODE_MIN_TOOLS;
    const eligible = tools.filter(tool => tool.location === 'SERVER' &&
      (tool.permission === 'READ' || tool.permission === 'WRITE'));
    const codemodeEnabled = shouldEnableSessionCodemode(tools.length, effectiveMode, minTools);

    // JSON-RPC ids are local to one tool session. Never derive a receipt from model arguments.
    const scope = randomUUID();
    const forCall = (rpcId: string | number | null | undefined) =>
      rpcId == null ? context : { ...context, callId: JSON.stringify([scope, rpcId]) };
    const discover = actions && createDiscovery(tools, actions, codemodeEnabled,
      (name, args, action, id) => this.invokeTool(token, name, args, action ? forCall(id) : context, action));

    let disposeCodemode: (() => Promise<void>) | undefined;
    if (codemodeEnabled) {
      // worker.on('message') 回调会脱离 AsyncLocalStorage；记录当次 codemode Span 上下文以保持父子链路。
      let activeCodemodeCtx = otelContext.active();
      const runner = createSessionCodemodeRunner(
        tools,
        (toolName, args) => otelContext.with(activeCodemodeCtx, () => this.invokeTool(token, toolName, args, context)),
        this.deps.codemodeOptions,
      );
      disposeCodemode = () => runner.dispose();
      register = server => {
        server.registerTool(
          'codemode',
          {
            description: discover ? readCodeHelp : runner.description,
            annotations: { readOnlyHint: tools.every(tool => tool.permission === 'READ') },
            inputSchema: toolInput(z.object({
              code: z.string().min(1).describe('Async JavaScript body calling `await tools.<name>(args)`'),
            })),
          },
          async (args: Record<string, unknown>) => {
            const code = typeof args['code'] === 'string' ? args['code'] : '';
            const run = () => {
              activeCodemodeCtx = otelContext.active();
              return runner.execute(code);
            };
            const outcome = this.deps.telemetry
              ? await this.deps.telemetry.withAgentSpan('mcp.codemode', async span => {
                  const res = await run();
                  span.setAttribute('mcp.codemode.ok', res.ok);
                  span.setAttribute('mcp.codemode.call_count', res.callCount);
                  if (!res.ok) span.setStatus({ code: SpanStatusCode.ERROR });
                  return res;
                })
              : await run();
            return {
              content: [{ type: 'text' as const, text: outcome.text }],
              ...(outcome.ok ? {} : { isError: true }),
            };
          },
        );
      };
    } else {
      register = server => {
        if (discover) return;
        for (const tool of tools) {
          const schema = toolObject(tool.schema);
          server.registerTool(
            tool.name,
            {
              description: tool.description,
              // The live session supplies identity after MCP validates the public arguments.
              inputSchema: toolInput('userId' in schema.shape ? schema.omit({ userId: true }).strict() : schema),
              annotations: { readOnlyHint: tool.permission === 'READ' },
            },
            async (args: Record<string, unknown>, { mcpReq }) => {
              const res = await this.invokeTool(token, tool.name, args, tool.permission === 'WRITE' ? forCall(mcpReq.id) : context);
              if (!res.ok) {
                const message = res.error instanceof BusinessError ? res.error.userMessage : String(res.error);
                return { content: [{ type: 'text' as const, text: message }], isError: true };
              }
              return { content: [{ type: 'text' as const, text: JSON.stringify(res.value) }] };
            },
          );
        }
      };
    }

    const factory = () => {
      const instance = makeServer();
      register(instance);
      discover?.(instance);
      return instance;
    };
    const modern = createMcpHandler(factory, { legacy: 'reject' });
    const server = factory();
    const transport = sessionTransport(health);
    void server.connect(transport);
    this.entries.set(token, {
      server,
      modern,
      transport,
      health,
      codemodeEnabled,
      disposeCodemode,
      createdAt: Date.now(),
      pending: new Set(),
      revoked: new AbortController(),
      scoped: new Map([...tools, ...(actions ?? [])].map(tool => [tool.name, tool])),
      approvalTools: discover ? new Set([...discoveryNames, ...(codemodeEnabled ? ['codemode'] : [])]) : new Set(codemodeEnabled
        ? (eligible.length === tools.length ? ['codemode'] : [])
        : eligible.map(tool => tool.name)),
      ...context,
    });
    return {
      token,
      health,
      codemodeEnabled,
      spec: {
        name: SESSION_MCP_SERVER_NAME,
        type: 'http',
        url: `${this.deps.resolveBaseUrl().replace(/\/$/, '')}/mcp/session/${token}`,
        headers: [],
      },
    };
  }

  public canRequestTool(token: string, name: string): boolean {
    const entry = this.entries.get(token);
    return !!entry?.health.hasDiscoveredClient && entry.approvalTools.has(name);
  }

  public isCodemodeEnabled(token: string): boolean {
    return this.entries.get(token)?.codemodeEnabled === true;
  }

  public getHealth(token: string): McpConnectionHealth | undefined {
    return this.entries.get(token)?.health;
  }

  public async handleRequest(token: string, req: Request): Promise<Response> {
    const entry = this.entries.get(token);
    if (!entry) {
      const sessionId = req.method === 'DELETE' && req.headers.get('mcp-session-id');
      if (sessionId && (this.released.get(releaseKey(token, sessionId)) ?? 0) > Date.now()) {
        return new Response(null, { status: 200 });
      }
      return Response.json({ error: 'unknown session tool bridge' }, { status: 404 });
    }
    const [checkDiscovery, legacy] = await Promise.all([isToolsListRequest(req), isLegacyRequest(req)]);
    if (this.entries.get(token) !== entry) return new Response(null, { status: 404 });
    const parent = this.turnContexts.get(entry.sessionId) ?? ROOT_CONTEXT;
    if (!legacy) {
      const res = await otelContext.with(parent, () => entry.modern.fetch(req));
      if (checkDiscovery && res.ok && this.entries.get(token) === entry) entry.health.discovered(entry.modern);
      return res;
    }
    // A runtime can close its HTTP session and initialize again on the same live endpoint.
    // The SDK validates initialize and the new session ID. Never recycle a closed transport.
    if (!entry.server.isConnected() && req.method === 'POST' && !req.headers.has('mcp-session-id')) {
      entry.transport = sessionTransport(entry.health);
      await entry.server.connect(entry.transport);
      if (this.entries.get(token) !== entry) return new Response(null, { status: 404 });
    }
    const transport = entry.transport;
    const res = await otelContext.with(parent, () => transport.handleRequest(req));
    if (checkDiscovery && res.ok && this.entries.get(token) === entry &&
        entry.transport === transport && entry.server.isConnected()) {
      entry.health.discovered(transport);
    }
    return res;
  }

  public async revokeAndDrain(token: string): Promise<void> {
    const entry = this.entries.get(token);
    if (!entry) return;
    this.entries.delete(token);
    entry.revoked.abort();
    this.records.delete(token);
    const sessionId = entry.transport.sessionId;
    entry.health.closed(entry.transport);
    entry.health.closed(entry.modern);
    const results = await Promise.allSettled([entry.modern.close(), entry.disposeCodemode?.(), ...entry.pending]);
    await entry.server.close();
    if (results.some(item => item.status === 'rejected')) {
      throw new BusinessError('E_MCP_CLEANUP', '工具执行或释放失败。', 'AGENT_RUNTIME');
    }
    if (sessionId) {
      const now = Date.now();
      for (const [key, expiry] of this.released) {
        if (expiry > now && this.released.size < 64) break;
        this.released.delete(key);
      }
      this.released.set(releaseKey(token, sessionId), now + DELETE_RECEIPT_TTL_MS);
    }
  }

  public revoke(token: string): boolean {
    if (!this.entries.has(token)) return false;
    void this.revokeAndDrain(token).catch(() => console.warn('[mcp] 工具释放失败'));
    return true;
  }

  public sweep(now = Date.now(), maxAgeMs = BRIDGE_TTL_MS): number {
    let removed = 0;
    for (const [token, entry] of this.entries) {
      if (!entry.pending.size && now - entry.createdAt > maxAgeMs && this.revoke(token)) removed++;
    }
    return removed;
  }

  /**
   * 取回并清空某 token 的调用记录（批处理收割：会话 close 前调用，revoke 后记录消失）。
   * 纯内存，不落盘。
   */
  public takeRecords(token: string): SessionToolCallRecord[] {
    const list = this.records.get(token) ?? [];
    this.records.delete(token);
    return list;
  }

  /** 只读查看（不清空）。 */
  public peekRecords(token: string): SessionToolCallRecord[] {
    return [...(this.records.get(token) ?? [])];
  }
}
