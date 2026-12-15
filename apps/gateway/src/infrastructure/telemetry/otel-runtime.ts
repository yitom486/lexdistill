import {
  context,
  trace,
  SpanKind,
  INVALID_SPAN_CONTEXT,
  SpanStatusCode,
  type Attributes,
  type HrTime,
  type Span,
  type SpanOptions,
  type Tracer,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  SimpleSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { setLogContextResolver, logger } from '@lexdistill/shared';
import {
  SqliteTelemetryStore,
  deriveTelemetryDbPath,
  type TelemetrySpanRecord,
  type TelemetryStoreOptions,
} from './telemetry-store.js';

let globalHooksInstalled = false;

function ensureGlobalOtelContextHooks(): void {
  if (globalHooksInstalled) return;
  globalHooksInstalled = true;
  try {
    const manager = new AsyncLocalStorageContextManager();
    manager.enable();
    context.setGlobalContextManager(manager);
  } catch (cause) {
    logger.warn('Failed to register OTel AsyncLocalStorageContextManager', { cause: String(cause) });
  }
  setLogContextResolver(() => {
    const active = trace.getActiveSpan();
    if (!active) return undefined;
    const ctx = active.spanContext();
    if (!ctx.traceId || !ctx.spanId) return undefined;
    return { traceId: ctx.traceId, spanId: ctx.spanId };
  });
}

function hrTimeToMs([seconds, nanoseconds]: HrTime): number {
  return seconds * 1000 + nanoseconds / 1_000_000;
}

function extractUserId(attributes: Attributes): string | null {
  const raw = attributes['user.id'];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function toSpanRecord(span: ReadableSpan): TelemetrySpanRecord {
  const ctx = span.spanContext();
  return {
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId: span.parentSpanContext?.spanId ?? null,
    name: span.name,
    kind: span.kind,
    statusCode: span.status.code,
    statusMessage: span.status.message ?? null,
    startTimeMs: hrTimeToMs(span.startTime),
    endTimeMs: hrTimeToMs(span.endTime),
    durationMs: hrTimeToMs(span.duration),
    attributes: { ...span.attributes },
    events: span.events.map((event) => ({
      name: event.name,
      timeMs: hrTimeToMs(event.time),
      attributes: { ...(event.attributes ?? {}) },
    })),
    resource: { ...span.resource.attributes },
    userId: extractUserId(span.attributes),
  };
}

class SqliteSpanExporter implements SpanExporter {
  constructor(private readonly store: SqliteTelemetryStore) {}

  export(spans: ReadableSpan[], resultCallback: (result: { code: 0 | 1; error?: Error }) => void): void {
    try {
      this.store.recordSpans(spans.map(toSpanRecord));
      resultCallback({ code: 0 });
    } catch (error) {
      resultCallback({
        code: 1,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
  }

  async shutdown(): Promise<void> {
    // Store lifecycle is owned by TelemetryRuntime.shutdown() after all processors flush.
  }

  async forceFlush(): Promise<void> {
    // SQLite writes synchronously inside export().
  }
}

export interface TelemetryRuntimeConfig {
  dbPath?: string;
  mainDbPath?: string;
  serviceName?: string;
  otlpEndpoint?: string | undefined;
  storeOptions?: TelemetryStoreOptions;
  agentTracing?: boolean;
}

export interface TelemetryRuntime {
  readonly store: SqliteTelemetryStore;
  readonly tracer: Tracer;
  withAgentSpan<T>(name: 'ws.turn' | 'mcp.tool_call' | 'mcp.codemode', fn: (span: Span) => Promise<T>): Promise<T>;
  /** 在独立子 Span 中执行异步/同步函数，自动传播 AsyncLocalStorage 上下文、记录异常与状态并在结束时落库。 */
  withSpan<T>(
    name: string,
    optionsOrFn: SpanOptions | ((span: Span) => Promise<T> | T),
    maybeFn?: (span: Span) => Promise<T> | T,
  ): Promise<T>;
  /** 在当前活动 Span 上追加一条事件；无活动 Span 时安全空操作。 */
  addActiveEvent(name: string, attributes?: Attributes): void;
  /** 获取当前活动 OTel Trace ID（无活动 Span 返回 undefined）。 */
  getActiveTraceId(): string | undefined;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * 构建网关 OpenTelemetry 运行时：
 * - AsyncLocalStorage 上下文传播 + 日志自动关联 (`traceId`/`spanId`)
 * - 独立 `lexdistill-telemetry.db` SQLite SpanExporter（本地 Trace / Waterfall / 导入事件唯一持久化入口）
 * - 可选 `OTEL_EXPORTER_OTLP_ENDPOINT` OTLP/HTTP 转发（对接 Jaeger / Grafana Tempo 等外置后端）
 */
export function createTelemetryRuntime(config: TelemetryRuntimeConfig = {}): TelemetryRuntime {
  ensureGlobalOtelContextHooks();

  const resolvedPath =
    config.dbPath ?? deriveTelemetryDbPath(config.mainDbPath ?? ':memory:');
  const store = new SqliteTelemetryStore(resolvedPath, config.storeOptions);

  const spanProcessors: SpanProcessor[] = [
    new SimpleSpanProcessor(new SqliteSpanExporter(store)),
  ];

  const otlpEndpoint =
    config.otlpEndpoint !== undefined
      ? config.otlpEndpoint
      : process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (otlpEndpoint && otlpEndpoint.trim()) {
    const trimmed = otlpEndpoint.trim();
    const url = trimmed.endsWith('/v1/traces') ? trimmed : `${trimmed.replace(/\/+$/, '')}/v1/traces`;
    spanProcessors.push(new BatchSpanProcessor(new OTLPTraceExporter({ url })));
  }

  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({
      'service.name': config.serviceName ?? 'lexdistill-gateway',
    }),
    spanProcessors,
  });

  // Agent diagnostics are local only. The synchronous processor has no export queue.
  const agentProvider = new BasicTracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'lexdistill-agent' }),
    spanProcessors: [new SimpleSpanProcessor(new SqliteSpanExporter(store))],
  });
  const agentTracer = agentProvider.getTracer('lexdistill-agent');
  const agentEnabled = config.agentTracing ?? process.env.LEXDISTILL_AGENT_TRACING !== '0';
  const tracer = provider.getTracer('lexdistill-gateway');
  let isShutdown = false;

  return {
    store,
    tracer,
    async withAgentSpan(name, fn) {
      if (!agentEnabled || isShutdown) return fn(trace.wrapSpanContext(INVALID_SPAN_CONTEXT));
      return agentTracer.startActiveSpan(name, async span => {
        try {
          return await fn(span);
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      });
    },
    async withSpan<T>(
      name: string,
      optionsOrFn: SpanOptions | ((span: Span) => Promise<T> | T),
      maybeFn?: (span: Span) => Promise<T> | T,
    ): Promise<T> {
      const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn!;
      const options: SpanOptions = typeof optionsOrFn === 'function'
        ? { kind: SpanKind.INTERNAL }
        : { kind: SpanKind.INTERNAL, ...optionsOrFn };

      return tracer.startActiveSpan(name, options, async (span) => {
        try {
          const result = await fn(span);
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (error) {
          span.recordException(error instanceof Error ? error : String(error));
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        } finally {
          span.end();
        }
      });
    },
    addActiveEvent(name: string, attributes?: Attributes): void {
      const span = trace.getActiveSpan();
      if (!span) return;
      span.addEvent(name, attributes);
    },
    getActiveTraceId(): string | undefined {
      const span = trace.getActiveSpan();
      const traceId = span?.spanContext().traceId;
      return traceId && traceId.length > 0 ? traceId : undefined;
    },
    async forceFlush(): Promise<void> {
      if (isShutdown) return;
      await provider.forceFlush();
    },
    async shutdown(): Promise<void> {
      if (isShutdown) return;
      isShutdown = true;
      try {
        await agentProvider.shutdown();
        await provider.shutdown();
      } finally {
        store.close();
      }
    },
  };
}

export { SpanKind, SpanStatusCode };
