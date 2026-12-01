/**
 * 轻量分级日志门面（@lexdistill/shared，运行中立：Web / Gateway / Adapter 通用）。
 *
 * 约定（配合 AGENTS.md §2 错误链）：
 * - 面向用户的失败一律走 `BusinessError.userMessage`（toast / 空状态），不得依赖控制台。
 * - `console.*` 不得散落在业务文件中；需要诊断日志时统一走本门面。
 * - `debug` / `info` 默认静默（生产控制台零刷屏），`warn` / `error` 透出；
 *   本地联调时用 `setLogLevel('debug')` 打开。
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export interface LogTraceContext {
  traceId: string;
  spanId: string;
}

type LogContextResolver = () => LogTraceContext | undefined;

let currentLevel: LogLevel = 'warn';
let contextResolver: LogContextResolver | undefined;

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

export function getLogLevel(): LogLevel {
  return currentLevel;
}

/** 注入可选日志上下文解析器（如 OTel active span traceId/spanId），不直接依赖遥测包。 */
export function setLogContextResolver(resolver: LogContextResolver | undefined): void {
  contextResolver = resolver;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withTraceContext(args: unknown[]): unknown[] {
  const ctx = contextResolver?.();
  if (!ctx || !ctx.traceId || !ctx.spanId) return args;
  if (args.length > 0) {
    const last = args[args.length - 1];
    if (isPlainRecord(last)) {
      return [
        ...args.slice(0, -1),
        { traceId: ctx.traceId, spanId: ctx.spanId, ...last },
      ];
    }
  }
  return [...args, { traceId: ctx.traceId, spanId: ctx.spanId }];
}

function emit(level: LogLevel, args: unknown[]): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel]) return;
  const payload = withTraceContext(args);
  if (level === 'error') console.error(...payload);
  else if (level === 'warn') console.warn(...payload);
  else if (level === 'info') console.info(...payload);
  else console.debug(...payload);
}

export const logger = {
  debug: (...args: unknown[]): void => emit('debug', args),
  info: (...args: unknown[]): void => emit('info', args),
  warn: (...args: unknown[]): void => emit('warn', args),
  error: (...args: unknown[]): void => emit('error', args),
};
