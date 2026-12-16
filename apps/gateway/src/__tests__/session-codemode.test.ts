import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { ToolDefinition } from '@lexdistill/tool-core';
import { AcpAdapter, type AcpAdapterOptions } from '@lexdistill/agent-runtime';
import { createTelemetryRuntime } from '../infrastructure/telemetry/otel-runtime.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import {
  DEFAULT_CODEMODE_MIN_TOOLS,
  shouldEnableSessionCodemode,
} from '../runtime/mcp/session-codemode.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function makeMockTool(name: string, description: string): ToolDefinition {
  const schema = z.object({
    term: z.string().optional().describe('Search term'),
    count: z.number().optional(),
  });
  return {
    name,
    description,
    schema,
    location: 'SERVER',
    permission: 'READ',
    async execute(args: unknown) {
      return ok({ tool: name, args });
    },
  } as unknown as ToolDefinition;
}

const FOUR_TOOLS: ToolDefinition[] = [
  makeMockTool('dictionary.lookup', 'Lookup word definition'),
  makeMockTool('cards.due', 'Fetch due flashcards'),
  makeMockTool('mistakes.list', 'List unresolved mistakes'),
  makeMockTool('notes.save', 'Save study note'),
];

async function rpc(bridge: SessionToolBridge, token: string, method: string, params: unknown, sessionId?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const res = await bridge.handleRequest(token, new Request('http://127.0.0.1/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  const text = await res.text();
  const payload = text.startsWith('event:') && text.includes('data: ')
    ? JSON.parse(text.split('data: ')[1]!.split('\n')[0]!)
    : JSON.parse(text || '{}');
  return { res, payload, sessionId: res.headers.get('mcp-session-id') ?? sessionId };
}

async function initSession(bridge: SessionToolBridge, token: string) {
  const init = await rpc(bridge, token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'codemode-test', version: '0' },
  });
  expect(init.res.status).toBe(200);
  return init.sessionId;
}

describe('SessionToolBridge Pi Code Mode 阈值策略与沙盒', () => {
  it('默认阈值 >3（>=4）：1~3 工具直连，4+ 工具启用 codemode；支持 on/off 显式覆盖', () => {
    expect(DEFAULT_CODEMODE_MIN_TOOLS).toBe(4);
    expect(shouldEnableSessionCodemode(0, 'auto')).toBe(false);
    expect(shouldEnableSessionCodemode(1, 'auto')).toBe(false);
    expect(shouldEnableSessionCodemode(3, 'auto')).toBe(false);
    expect(shouldEnableSessionCodemode(4, 'auto')).toBe(true);
    expect(shouldEnableSessionCodemode(10, 'auto')).toBe(true);
    expect(shouldEnableSessionCodemode(1, 'on')).toBe(true);
    expect(shouldEnableSessionCodemode(0, 'on')).toBe(false);
    expect(shouldEnableSessionCodemode(10, 'off')).toBe(false);
  });

  it('only advertises read-only MCP calls when every reachable tool is READ', async () => {
    const bridge = new SessionToolBridge({
      execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:9',
    });
    const list = async (tools: ToolDefinition[], codeMode: 'on' | 'off') => {
      const { token } = bridge.create('user', 'session', tools, { codeMode });
      cleanups.push(() => bridge.revokeAndDrain(token));
      const sid = await initSession(bridge, token);
      const { payload } = await rpc(bridge, token, 'tools/list', {}, sid);
      return payload.result.tools.map((item: { annotations?: { readOnlyHint?: boolean } }) =>
        item.annotations?.readOnlyHint === true);
    };
    const read = makeMockTool('read', 'read');
    const others = (['WRITE', 'SENSITIVE', 'DESTRUCTIVE'] as const).map(permission =>
      ({ ...makeMockTool(permission.toLowerCase(), permission), permission }));
    expect(await list([read, ...others], 'off')).toEqual([true, false, false, false]);
    expect(await list([read], 'on')).toEqual([true]);
    for (const tool of others) expect(await list([read, tool], 'on')).toEqual([false]);
  });

  it('tools/list 按工具数自动切换直连工具 vs 单一 codemode 工具', async () => {
    const bridge = new SessionToolBridge({
      execute: async (name, args) => ok({ name, args }),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    });

    const three = bridge.create('u1', 's-3', FOUR_TOOLS.slice(0, 3));
    cleanups.push(() => { bridge.revoke(three.token); });
    expect(three.codemodeEnabled).toBe(false);
    expect(bridge.isCodemodeEnabled(three.token)).toBe(false);
    const sid3 = await initSession(bridge, three.token);
    const list3 = await rpc(bridge, three.token, 'tools/list', {}, sid3);
    const names3 = ((list3.payload.result?.tools ?? []) as Array<{ name: string }>).map(t => t.name);
    expect(names3).toEqual(['dictionary.lookup', 'cards.due', 'mistakes.list']);

    const four = bridge.create('u1', 's-4', FOUR_TOOLS);
    cleanups.push(() => { bridge.revoke(four.token); });
    expect(four.codemodeEnabled).toBe(true);
    expect(bridge.isCodemodeEnabled(four.token)).toBe(true);
    const sid4 = await initSession(bridge, four.token);
    const list4 = await rpc(bridge, four.token, 'tools/list', {}, sid4);
    const tools4 = (list4.payload.result?.tools ?? []) as Array<{ name: string; description?: string }>;
    expect(tools4.map(t => t.name)).toEqual(['codemode']);
    expect(tools4[0]?.description).toContain('declare const tools');
    expect(tools4[0]?.description).toContain('dictionary_lookup');
    expect(tools4[0]?.description).toContain('notes_save');
  });

  it('QuickJS 沙盒内支持顺序与并发多工具编排，并完整收割 invoke 记录与 OTel 子 Span', async () => {
    const telemetry = createTelemetryRuntime({ dbPath: ':memory:' });
    cleanups.push(() => telemetry.shutdown());

    const bridge = new SessionToolBridge({
      telemetry,
      resolveBaseUrl: () => 'http://127.0.0.1:9',
      execute: async (toolName, args) => {
        if (toolName === 'dictionary.lookup') {
          return ok({ term: (args as { term?: string }).term, gloss: 'morning' });
        }
        if (toolName === 'cards.due') {
          return ok([{ id: 'c1', due: true }, { id: 'c2', due: false }]);
        }
        if (toolName === 'mistakes.list') {
          return ok(['m1', 'm2']);
        }
        if (toolName === 'notes.save') {
          return ok({ saved: true, note: args });
        }
        return err(new BusinessError('E_UNKNOWN_TOOL', `unknown ${toolName}`, 'VALIDATION'));
      },
    });

    const created = bridge.create('u-otel', 's-cm-1', FOUR_TOOLS);
    cleanups.push(() => { bridge.revoke(created.token); });
    const sid = await initSession(bridge, created.token);

    const script = `
      const [dict, due, mistakes] = await Promise.all([
        tools.dictionary_lookup({ term: "おはよう" }),
        tools.cards_due({}),
        tools.mistakes_list({}),
      ]);
      const dueOnly = due.filter((item) => item.due).map((item) => item.id);
      const saved = await tools["notes.save"]({ term: dict.gloss + ":" + dueOnly.join(",") });
      return { gloss: dict.gloss, dueOnly, mistakeCount: mistakes.length, saved: saved.saved };
    `;

    const callRes = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: { code: script },
    }, sid);

    expect(callRes.res.status).toBe(200);
    expect(callRes.payload.result?.isError).toBeUndefined();
    const returnedText = callRes.payload.result?.content?.[0]?.text ?? '';
    expect(JSON.parse(returnedText)).toEqual({
      gloss: 'morning',
      dueOnly: ['c1'],
      mistakeCount: 2,
      saved: true,
    });

    const records = bridge.takeRecords(created.token);
    expect(records.map(r => r.toolName)).toEqual([
      'dictionary.lookup',
      'cards.due',
      'mistakes.list',
      'notes.save',
    ]);
    expect(records.every(r => r.ok)).toBe(true);

    expect(telemetry.store.listTraces({ userId: 'u-otel' })).toEqual([]);
    const traces = telemetry.store.listTraces();
    expect(traces.length).toBe(1);
    const waterfall = telemetry.store.getTraceWaterfall(traces[0]!.traceId)!;
    const rootSpan = waterfall.spans.find(s => s.name === 'mcp.codemode');
    const childSpans = waterfall.spans.filter(s => s.name === 'mcp.tool_call');
    expect(rootSpan).toBeDefined();
    expect(childSpans.length).toBe(4);
    expect(childSpans.every(s => s.parentSpanId === rootSpan!.spanId)).toBe(true);
  });

  it('沙盒隔离宿主能力，对业务错误、脚本异常、超调与死循环提供安全边界', async () => {
    const bridge = new SessionToolBridge({
      resolveBaseUrl: () => 'http://127.0.0.1:9',
      codemodeOptions: { timeoutMs: 250, maxToolCalls: 3 },
      execute: async (toolName) => {
        if (toolName === 'mistakes.list') {
          return err(new BusinessError('E_FAIL_TOOL', '工具参数不合法', 'VALIDATION'));
        }
        return ok({ ok: true });
      },
    });
    const created = bridge.create('u1', 's-sec', FOUR_TOOLS);
    cleanups.push(() => { bridge.revoke(created.token); });
    const sid = await initSession(bridge, created.token);

    // 1. 宿主隔离：process / Bun / require / fetch 均为 undefined
    const iso = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: {
        code: 'return { proc: typeof process, bun: typeof Bun, req: typeof require, f: typeof fetch };',
      },
    }, sid);
    expect(JSON.parse(iso.payload.result?.content?.[0]?.text ?? '{}')).toEqual({
      proc: 'undefined',
      bun: 'undefined',
      req: 'undefined',
      f: 'undefined',
    });

    // 2. 业务工具失败在脚本内可捕获且如实传播错误文案
    const caughtErr = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: {
        code: 'try { await tools.mistakes_list({}); return "NO_THROW"; } catch (e) { return e.message; }',
      },
    }, sid);
    expect(caughtErr.payload.result?.content?.[0]?.text).toContain('工具参数不合法');

    // 3. 脚本语法/运行时错误回传 MCP isError=true
    const badSyntax = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: { code: 'return ((;' },
    }, sid);
    expect(badSyntax.payload.result?.isError).toBe(true);

    // 4. 超过单次最大工具调用数上限（3）阻断死循环刷库
    const overCalls = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: {
        code: 'for (let i = 0; i < 6; i++) { await tools.dictionary_lookup({ term: String(i) }); } return "done";',
      },
    }, sid);
    expect(overCalls.payload.result?.isError).toBe(true);
    expect(overCalls.payload.result?.content?.[0]?.text).toContain('limit exceeded');

    // 5. 死循环超时打断，不挂死宿主线程
    const started = Date.now();
    const spin = await rpc(bridge, created.token, 'tools/call', {
      name: 'codemode',
      arguments: { code: 'while (true) {}' },
    }, sid);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(spin.payload.result?.isError).toBe(true);
  });

  it('AcpAdapter 在网关侧已开启 Code Mode 时下发协议层 off，避免与 Agent PTC 双重套壳', async () => {
    const sentCodeModes: Array<string | undefined> = [];
    const closed: string[] = [];
    const client = {
      connect: async () => ({ ok: true as const, value: {} }),
      createSession: async (opts?: { codeMode?: 'on' | 'off' }) => {
        const sessionId = 'acp-cm-' + sentCodeModes.push(opts?.codeMode);
        return {
          ok: true as const,
          value: {
            sessionId,
            close: async () => { closed.push(sessionId); return { ok: true as const }; },
            prompt: async () => ({ ok: true as const, value: 'OK' }),
            setConfigOption: async () => ({ ok: true as const, value: 'ok' }),
          },
        };
      },
      disconnect: async () => undefined,
    } as unknown as Awaited<ReturnType<AcpAdapterOptions['createClient']>>;

    const adapter = new AcpAdapter({
      createClient: () => client,
      buildMcpServers: (tools) => [{ name: 'lexdistill-session', count: tools.length }],
      isGatewayCodemodeActive: (spec) => ((spec as { count?: number }).count ?? 0) >= 4,
    });

    await adapter.createSession({ sessionId: 's-small', userId: 'u1', tools: FOUR_TOOLS.slice(0, 2) });
    await adapter.createSession({ sessionId: 's-large', userId: 'u1', tools: FOUR_TOOLS });
    expect(sentCodeModes).toEqual(['on', 'off']);
    await adapter.shutdown('test');
    expect(closed.sort()).toEqual(['acp-cm-1', 'acp-cm-2']);
  });
});
