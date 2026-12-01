import { randomUUID } from 'node:crypto';
import { context as otelContext } from '@opentelemetry/api';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { McpConnectionHealth } from '@yitom/acp-client';
import type { ToolDefinition } from '@lexdistill/tool-core';
import { BusinessError, type Result } from '@lexdistill/shared';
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
}

export interface SessionToolBridgeDeps {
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

export interface SessionMcpServerSpec {
  name: string;
  type: 'http';
  url: string;
  headers: Array<{ name: string; value: string }>;
}

interface BridgeEntry {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  health: McpConnectionHealth;
  codemodeEnabled: boolean;
  disposeCodemode?: (() => Promise<void>) | undefined;
  createdAt: number;
  toolNames: string[];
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

const BRIDGE_TTL_MS = 30 * 60 * 1000;

/** zod shape 提取（与 textbook-mcp-server 同规则：ZodEffects 取内层，跨包 instanceof 不可靠）。 */
function zodShapeOf(tool: ToolDefinition): Record<string, z.ZodTypeAny> {
  const schema = tool.schema as unknown as {
    _def?: { typeName?: string };
    innerType?: () => { shape?: Record<string, z.ZodTypeAny> };
    shape?: Record<string, z.ZodTypeAny>;
  };
  const inner =
    schema._def?.typeName === 'ZodEffects' && typeof schema.innerType === 'function'
      ? schema.innerType()
      : schema;
  return inner.shape ?? {};
}

export class SessionToolBridge {
  private readonly entries = new Map<string, BridgeEntry & SessionToolCallContext>();
  private readonly records = new Map<string, SessionToolCallRecord[]>();

  constructor(private readonly deps: SessionToolBridgeDeps) {}

  private async invokeTool(
    token: string,
    toolName: string,
    args: unknown,
    context: SessionToolCallContext,
  ): Promise<Result<unknown, BusinessError>> {
    const executeTool = () => this.deps.execute(toolName, args, context);
    const res = this.deps.telemetry
      ? await this.deps.telemetry.withSpan(
          'mcp.tool_call',
          {
            attributes: {
              'mcp.tool.name': toolName,
              'user.id': context.userId,
              'session.id': context.sessionId,
            },
          },
          async (span) => {
            const outcome = await executeTool();
            span.setAttribute('mcp.tool.ok', outcome.ok);
            if (!outcome.ok && outcome.error instanceof BusinessError) {
              span.setAttribute('error.code', outcome.error.code);
            }
            return outcome;
          },
        )
      : await executeTool();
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
    options?: { codeMode?: SessionCodeMode | undefined },
  ): { token: string; spec: SessionMcpServerSpec; health: McpConnectionHealth; codemodeEnabled: boolean } {
    const token = `st-${randomUUID()}`;
    const server = new McpServer({ name: 'lexdistill-session-tools', version: '1.0.0' });
    const health = new McpConnectionHealth();
    const context: SessionToolCallContext = { userId, sessionId };
    const effectiveMode: SessionCodeMode =
      options?.codeMode
      ?? this.deps.codeMode
      ?? normalizeSessionCodeMode(process.env['LEXDISTILL_CODEMODE'])
      ?? 'auto';
    const minTools = this.deps.codeModeMinTools ?? DEFAULT_CODEMODE_MIN_TOOLS;
    const codemodeEnabled = shouldEnableSessionCodemode(tools.length, effectiveMode, minTools);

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
      server.registerTool(
        'codemode',
        {
          description: runner.description,
          inputSchema: {
            code: z.string().min(1).describe('Async JavaScript body calling `await tools.<name>(args)`'),
          },
        },
        async (args: Record<string, unknown>) => {
          const code = typeof args['code'] === 'string' ? args['code'] : '';
          const run = () => {
            activeCodemodeCtx = otelContext.active();
            return runner.execute(code);
          };
          const outcome = this.deps.telemetry
            ? await this.deps.telemetry.withSpan(
                'mcp.codemode',
                {
                  attributes: {
                    'mcp.codemode.tool_count': runner.toolCount,
                    'user.id': userId,
                    'session.id': sessionId,
                  },
                },
                async (span) => {
                  const res = await run();
                  span.setAttribute('mcp.codemode.ok', res.ok);
                  span.setAttribute('mcp.codemode.call_count', res.callCount);
                  return res;
                },
              )
            : await run();
          return {
            content: [{ type: 'text' as const, text: outcome.text }],
            ...(outcome.ok ? {} : { isError: true }),
          };
        },
      );
    } else {
      for (const tool of tools) {
        server.registerTool(
          tool.name,
          { description: tool.description, inputSchema: zodShapeOf(tool) },
          async (args: Record<string, unknown>) => {
            const res = await this.invokeTool(token, tool.name, args, context);
            if (!res.ok) {
              const message = res.error instanceof BusinessError ? res.error.userMessage : String(res.error);
              return { content: [{ type: 'text' as const, text: message }], isError: true };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify(res.value) }] };
          },
        );
      }
    }

    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    transport.onclose = () => { health.closed(transport); };
    void server.connect(transport);
    this.entries.set(token, {
      server,
      transport,
      health,
      codemodeEnabled,
      disposeCodemode,
      createdAt: Date.now(),
      toolNames: tools.map(tool => tool.name),
      ...context,
    });
    return {
      token,
      health,
      codemodeEnabled,
      spec: {
        name: 'lexdistill-session',
        type: 'http',
        url: `${this.deps.resolveBaseUrl().replace(/\/$/, '')}/mcp/session/${token}`,
        headers: [],
      },
    };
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
      return Response.json({ error: 'unknown session tool bridge' }, { status: 404 });
    }
    const checkDiscovery = await isToolsListRequest(req);
    const res = await entry.transport.handleRequest(req);
    if (checkDiscovery && res.ok) {
      entry.health.discovered(entry.transport);
    }
    return res;
  }

  public revoke(token: string): boolean {
    const entry = this.entries.get(token);
    if (entry) {
      entry.health.closed(entry.transport);
      void entry.disposeCodemode?.();
    }
    this.records.delete(token);
    return this.entries.delete(token);
  }

  public sweep(now = Date.now(), maxAgeMs = BRIDGE_TTL_MS): number {
    let removed = 0;
    for (const [token, entry] of this.entries) {
      if (now - entry.createdAt > maxAgeMs) {
        entry.health.closed(entry.transport);
        void entry.disposeCodemode?.();
        this.entries.delete(token);
        this.records.delete(token);
        removed += 1;
      }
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
