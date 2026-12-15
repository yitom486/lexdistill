import {
  CodemodeSandbox,
  renderDeclarations,
  toCodemodeIdentifier,
  type CodemodeJsonSchema,
  type CodemodeOutputItem,
  type CodemodeResult,
  type CodemodeTool,
} from '@earendil-works/pi-codemode';
import type { ToolDefinition } from '@lexdistill/tool-core';
import { BusinessError, type Result } from '@lexdistill/shared';
import { resolveBundledCodemodeRuntime } from './codemode-wasm.js';

export type SessionCodeMode = 'auto' | 'on' | 'off';

/** 默认超过 3 个工具（>= 4）自动启用 Pi Code Mode（QuickJS WASM 沙盒）。 */
export const DEFAULT_CODEMODE_MIN_TOOLS = 4;
export const DEFAULT_CODEMODE_TIMEOUT_MS = 15_000;
export const DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
export const DEFAULT_CODEMODE_MAX_TOOL_CALLS = 40;
export const DEFAULT_CODEMODE_MAX_OUTPUT_CHARS = 16_000;

export function normalizeSessionCodeMode(raw: string | undefined): SessionCodeMode | undefined {
  const v = raw?.trim().toLowerCase();
  if (v === 'auto' || v === 'on' || v === 'off') return v;
  return undefined;
}

export function shouldEnableSessionCodemode(
  toolCount: number,
  mode: SessionCodeMode = 'auto',
  minTools = DEFAULT_CODEMODE_MIN_TOOLS,
): boolean {
  if (toolCount <= 0 || mode === 'off') return false;
  if (mode === 'on') return true;
  return toolCount >= minTools;
}

interface ZodDefLike {
  typeName?: string;
  description?: string;
  innerType?: { _def?: ZodDefLike };
  type?: { _def?: ZodDefLike };
  schema?: { _def?: ZodDefLike };
  shape?: (() => Record<string, unknown>) | Record<string, unknown>;
  values?: unknown;
  value?: unknown;
  valueType?: { _def?: ZodDefLike };
  options?: Array<{ _def?: ZodDefLike }>;
}

function descriptionOf(def: ZodDefLike | undefined, fallback?: string): string | undefined {
  return typeof def?.description === 'string' && def.description.trim() ? def.description.trim() : fallback;
}

/** 轻量 Zod → JSON Schema 转换（跨包只读 _def，专供 renderDeclarations 生成紧凑 TS 签名）。 */
export function zodSchemaToJsonSchema(schema: unknown, depth = 0): CodemodeJsonSchema {
  if (depth > 8 || !schema || typeof schema !== 'object') return {};
  const def = (schema as { _def?: ZodDefLike })._def;
  if (!def || typeof def.typeName !== 'string') return {};
  const desc = descriptionOf(def);
  const attachDesc = (node: Record<string, unknown>, extraDesc?: string): Record<string, unknown> => {
    const finalDesc = extraDesc ?? desc;
    return finalDesc && !node['description'] ? { ...node, description: finalDesc } : node;
  };

  switch (def.typeName) {
    case 'ZodOptional':
    case 'ZodDefault':
    case 'ZodNullable':
    case 'ZodReadonly':
    case 'ZodBranded':
      return attachDesc(zodSchemaToJsonSchema(def.innerType, depth + 1) as Record<string, unknown>, desc);
    case 'ZodEffects':
      return attachDesc(zodSchemaToJsonSchema(def.schema, depth + 1) as Record<string, unknown>, desc);
    case 'ZodString':
      return attachDesc({ type: 'string' });
    case 'ZodNumber':
      return attachDesc({ type: 'number' });
    case 'ZodBoolean':
      return attachDesc({ type: 'boolean' });
    case 'ZodLiteral':
      return attachDesc({ const: def.value });
    case 'ZodEnum':
      return attachDesc(Array.isArray(def.values) ? { enum: def.values } : { type: 'string' });
    case 'ZodNativeEnum':
      return attachDesc(def.values && typeof def.values === 'object' ? { enum: Object.values(def.values) } : { type: 'string' });
    case 'ZodArray':
      return attachDesc({ type: 'array', items: zodSchemaToJsonSchema(def.type, depth + 1) });
    case 'ZodRecord':
      return attachDesc({
        type: 'object',
        additionalProperties: def.valueType ? zodSchemaToJsonSchema(def.valueType, depth + 1) : true,
      });
    case 'ZodUnion':
      return attachDesc(
        Array.isArray(def.options)
          ? { anyOf: def.options.map((opt) => zodSchemaToJsonSchema(opt, depth + 1)) }
          : {},
      );
    case 'ZodObject': {
      const rawShape = typeof def.shape === 'function' ? def.shape() : def.shape;
      if (!rawShape || typeof rawShape !== 'object') return attachDesc({ type: 'object' });
      const properties: Record<string, CodemodeJsonSchema> = {};
      const required: string[] = [];
      for (const [key, field] of Object.entries(rawShape)) {
        properties[key] = zodSchemaToJsonSchema(field, depth + 1);
        const fieldType = (field as { _def?: ZodDefLike } | undefined)?._def?.typeName;
        if (fieldType !== 'ZodOptional' && fieldType !== 'ZodDefault') required.push(key);
      }
      return attachDesc({
        type: 'object',
        properties,
        ...(required.length > 0 ? { required } : {}),
      });
    }
    default:
      return attachDesc({});
  }
}

export interface SessionCodemodeOptions {
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxToolCalls?: number;
  maxOutputChars?: number;
}

export interface SessionCodemodeExecution {
  ok: boolean;
  text: string;
  callCount: number;
  errorMessage?: string;
}

export interface SessionCodemodeRunner {
  readonly description: string;
  readonly toolCount: number;
  execute(code: string): Promise<SessionCodemodeExecution>;
  dispose(): Promise<void>;
}

function formatOutputText(items: readonly CodemodeOutputItem[], value: unknown, maxChars: number): string {
  const parts: string[] = [];
  for (const item of items) {
    if (item.type === 'text') parts.push(item.text);
    else parts.push(`[image ${item.mimeType}]`);
  }
  if (value !== undefined) {
    parts.push(typeof value === 'string' ? value : JSON.stringify(value));
  }
  const joined = parts.join('\n').trim() || 'null';
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n... [truncated ${joined.length - maxChars} chars]`;
}

function formatErrorMessage(result: Extract<CodemodeResult, { ok: false }>): string {
  return result.error.stack || `${result.error.kind}: ${result.error.message}`;
}

export function createSessionCodemodeRunner(
  tools: readonly ToolDefinition[],
  invokeTool: (toolName: string, args: unknown) => Promise<Result<unknown, BusinessError>>,
  options: SessionCodemodeOptions = {},
): SessionCodemodeRunner {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CODEMODE_TIMEOUT_MS;
  const memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES;
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_CODEMODE_MAX_TOOL_CALLS;
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_CODEMODE_MAX_OUTPUT_CHARS;

  const declaredTools: CodemodeTool[] = tools.map((tool) => ({
    name: tool.name,
    description: `${tool.description} (id: tools.${toCodemodeIdentifier(tool.name)} / tools[${JSON.stringify(tool.name)}])`,
    inputSchema: zodSchemaToJsonSchema(tool.schema),
    execute: async () => undefined,
  }));

  const declarations = renderDeclarations({ tools: declaredTools });
  const description = [
    'Execute async JavaScript inside an isolated QuickJS WASM sandbox to batch, filter, and orchestrate session tools.',
    'Write the body of an async function (top-level `await` and `return` work). Output via `return` or `text(...)`; never dump huge raw lists back if filtering in JS suffices.',
    'Note: only the final return value / `text()` enters your context. Timers, network, filesystem, and `process` are disabled.',
    '',
    declarations,
  ].join('\n');

  let activeSandbox: CodemodeSandbox | null = null;
  let disposed = false;

  return {
    description,
    toolCount: tools.length,
    async execute(code: string): Promise<SessionCodemodeExecution> {
      if (activeSandbox) {
        return { ok: false, text: 'Session sandbox is busy.', callCount: 0, errorMessage: 'sandbox busy' };
      }
      if (disposed) {
        return { ok: false, text: 'Session codemode sandbox has been closed.', callCount: 0, errorMessage: 'sandbox closed' };
      }
      let callCount = 0;
      const runtimeTools: CodemodeTool[] = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: zodSchemaToJsonSchema(tool.schema),
        execute: async (args) => {
          callCount += 1;
          if (callCount > maxToolCalls) {
            throw new Error(`Codemode tool call limit exceeded (${maxToolCalls})`);
          }
          const res = await invokeTool(tool.name, args ?? {});
          if (!res.ok) {
            throw new Error(res.error instanceof BusinessError ? res.error.userMessage : String(res.error));
          }
          return res.value;
        },
      }));

      const sandbox = new CodemodeSandbox({
        tools: runtimeTools,
        timeoutMs,
        memoryLimitBytes,
        ...resolveBundledCodemodeRuntime(),
      });
      activeSandbox = sandbox;
      try {
        const result = await sandbox.execute(code);
        if (!result.ok) {
          const errorMessage = formatErrorMessage(result);
          const partial = formatOutputText(result.output, undefined, maxOutputChars);
          const text = result.output.length > 0 ? `${partial}\n\nError: ${errorMessage}` : errorMessage;
          return { ok: false, text, callCount: result.calls.length, errorMessage };
        }
        return {
          ok: true,
          text: formatOutputText(result.output, result.value, maxOutputChars),
          callCount: result.calls.length,
        };
      } finally {
        if (activeSandbox === sandbox) activeSandbox = null;
        await sandbox.close().catch(() => undefined);
      }
    },
    async dispose(): Promise<void> {
      disposed = true;
      const current = activeSandbox;
      activeSandbox = null;
      if (current) await current.close().catch(() => undefined);
    },
  };
}
