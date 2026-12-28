import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it, setSystemTime } from 'bun:test';
import { ok } from '@lexdistill/shared';
import { Hono } from 'hono';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createAgentRoutes } from '../transport/http/agent-routes.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { MistakesListTool } from '../modules/learning-progress/tools/mistakes-list-tool.js';
import { DictionaryLookupTool } from '../modules/dictionary/tools/dictionary-lookup-tool.js';

/** 前端目录 id 契约（apps/web/src/config/agent-runtimes.ts）：后端 id 必须与之一致，改一处必改另一处。 */
const FRONTEND_RUNTIME_IDS = ['codex-native', 'claude', 'gemini', 'copilot', 'opencode', 'opencode-v2', 'cursor-cli', 'deepseek', 'antigravity'];

const repos: DrizzleLearnerRepository[] = [];

async function rpc(bridge: SessionToolBridge, token: string, method: string, params: unknown, sessionId?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const res = await bridge.handleRequest(token, new Request('http://127.0.0.1/mcp', {
    method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  const text = await res.text();
  const payload = text.startsWith('event:') && text.includes('data: ')
    ? JSON.parse(text.split('data: ')[1]!.split('\n')[0]!)
    : JSON.parse(text || '{}');
  return { res, payload, sessionId: res.headers.get('mcp-session-id') ?? sessionId };
}

describe('SessionToolBridge', () => {
  it('建端点→挂载工具→调用→撤销：未知 token 404，TTL sweep 可清', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const server = new GatewayServer(repo);
    const bridge = server.sessionToolBridge;
    const created = bridge.create('u1', 'sess-1', [new DictionaryLookupTool(repo)]);
    expect(created.token.startsWith('st-')).toBe(true);
    expect(created.health.discoveries).toBe(0);
    expect(created.spec.type).toBe('http');
    expect(created.spec.headers).toEqual([]);
    expect(created.spec.url).toContain(`/mcp/session/${created.token}`);

    const unknown = await bridge.handleRequest('st-nope', new Request('http://127.0.0.1/mcp'));
    expect(unknown.status).toBe(404);

    const init = await rpc(bridge, created.token, 'initialize',
      { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    expect(init.res.status).toBe(200);
    const listed = await rpc(bridge, created.token, 'tools/list', {}, init.sessionId);
    expect(listed.res.status).toBe(200);
    expect(JSON.stringify(listed.payload)).toContain('dictionary.lookup');
    expect(created.health.discoveries).toBe(1);

    const badCall = await rpc(bridge, created.token, 'tools/call',
      { name: 'dictionary.lookup', arguments: {} }, init.sessionId);
    expect(badCall.res.status).toBe(200);
    expect(JSON.stringify(badCall.payload)).toContain('isError');

    expect(bridge.revoke(created.token)).toBe(true);
    expect(created.health.disconnects).toBe(1);
    expect(bridge.revoke(created.token)).toBe(false);
    const after = await bridge.handleRequest(created.token, new Request('http://127.0.0.1/mcp'));
    expect(after.status).toBe(404);

    const second = bridge.create('u1', 'sess-2', [new DictionaryLookupTool(repo)]);
    expect(bridge.sweep(Date.now() + 31 * 60 * 1000)).toBe(1);
    expect(bridge.sweep()).toBe(0);
    void second;
    for (const item of repos.splice(0)) item.getRawDb().close();
  });
});

describe('GET /api/agent/runtimes', () => {
  it('id 与前端目录一致（＋custom 伪条目）；codex 配置态为布尔', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    try {
      const app = new Hono().route('/', createAgentRoutes({ repo, server: new GatewayServer(repo), port: 0 }));
      const res = await app.request('/api/agent/runtimes');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { runtimes: Array<{ id: string; label: string; hint: string; configured: boolean | null }> };
      expect(body.runtimes.map(entry => entry.id)).toEqual([...FRONTEND_RUNTIME_IDS, 'custom']);
      const codex = body.runtimes.find(entry => entry.id === 'codex-native');
      expect(typeof codex?.configured).toBe('boolean');
      expect(typeof codex?.label).toBe('string');
      const custom = body.runtimes.find(entry => entry.id === 'custom');
      expect(custom?.label).toBe('自定义 API');
      expect(typeof custom?.configured).toBe('boolean');
    } finally {
      repo.getRawDb().close();
    }
  });

  it('provider 状态脱敏；非法保存 400 且不写盘', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    try {
      const app = new Hono().route('/', createAgentRoutes({ repo, server: new GatewayServer(repo), port: 0 }));
      const status = await app.request('/api/agent/provider');
      expect(status.status).toBe(200);
      const body = (await status.json()) as { provider: { configured?: boolean; hasApiKey?: boolean; apiKey?: string } };
      expect(typeof body.provider.configured).toBe('boolean');
      expect(body.provider.apiKey).toBeUndefined();
      expect(body.provider.hasApiKey).not.toBe(true);
      const bad = await app.request('/api/agent/provider', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'not-a-url', model: '', apiKey: 'synthetic', wireApi: 'responses' }),
      });
      expect(bad.status).toBe(400);
      const legacy = await app.request('/api/agent/provider', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wireApi: 'chat', baseUrl: 'http://127.0.0.1:1', model: 'local-test', apiKey: '' }),
      });
      expect(legacy.status).toBe(400);
      expect(await legacy.text()).toContain('Responses API');
    } finally {
      repo.getRawDb().close();
    }
  });
});

it('revokes immediately, drains admitted calls and never resurrects records', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const repo = new DrizzleLearnerRepository(':memory:');
  const bridge = new SessionToolBridge({
    resolveBaseUrl: () => 'http://localhost',
    execute: async () => { entered.resolve(); await release.promise; return ok({}); },
  });
  const { token } = bridge.create('u', 's', [new DictionaryLookupTool(repo)]);
  const init = await rpc(bridge, token, 'initialize',
    { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  const call = rpc(bridge, token, 'tools/call',
    { name: 'dictionary.lookup', arguments: { word: 'hello', language: 'en', query: 'hello' } }, init.sessionId);
  await entered.promise;
  let closed = false;
  const done = bridge.revokeAndDrain(token).then(() => { closed = true; });
  expect((await bridge.handleRequest(token, new Request('http://localhost'))).status).toBe(404);
  expect(closed).toBe(false);
  const remove = (sessionId: string) => bridge.handleRequest(token, new Request('http://localhost', {
    method: 'DELETE', headers: { 'mcp-session-id': sessionId },
  }));
  expect((await remove(init.sessionId!)).status).toBe(404);
  release.resolve();
  await Promise.all([call, done]);
  expect((await remove('foreign')).status).toBe(404);
  expect((await remove(init.sessionId!)).status).toBe(200);
  expect((await bridge.handleRequest(token, new Request('http://localhost'))).status).toBe(404);
  expect(bridge.peekRecords(token)).toEqual([]);
  repo.getRawDb().close();
});

it('accepts a delayed CLI close receipt only for the matching released session, then expires it', async () => {
  const bridge = new SessionToolBridge({ resolveBaseUrl: () => 'http://localhost', execute: async () => ok({}) });
  const { token } = bridge.create('u', 's', []);
  const { sessionId } = await rpc(bridge, token, 'initialize',
    { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  const remove = async (id: string, key = token) => (await bridge.handleRequest(key, new Request('http://localhost', {
    method: 'DELETE', headers: { 'mcp-session-id': id },
  }))).status;
  const start = Date.now();
  try {
    setSystemTime(start);
    await bridge.revokeAndDrain(token);
    setSystemTime(start + 67_000);
    expect(await remove(sessionId!)).toBe(200);
    expect(await remove(sessionId!, 'different')).toBe(404);
    expect(await remove('different')).toBe(404);
    expect((await rpc(bridge, token, 'tools/list', {}, sessionId)).res.status).toBe(404);
    expect(bridge.getHealth(token)).toBeUndefined();
    setSystemTime(start + 120_001);
    expect(await remove(sessionId!)).toBe(404);
  } finally {
    setSystemTime();
  }
});

it('links a detached MCP request to its turn without storing identity, arguments or exception text', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const { telemetry } = new GatewayServer(repo);
  const secret = 'secret-user-key';
  const bridge = new SessionToolBridge({
    telemetry, resolveBaseUrl: () => 'http://localhost',
    execute: async () => { throw new Error(secret); },
  });
  const { token } = bridge.create(secret, secret, [new DictionaryLookupTool(repo)]);
  const init = await rpc(bridge, token, 'initialize',
    { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  const go = Promise.withResolvers<void>();
  const remote = go.promise.then(() => rpc(bridge, token, 'tools/call',
    { name: 'dictionary.lookup', arguments: { language: 'en', query: secret } }, init.sessionId));
  await bridge.traceTurn(secret, async () => { go.resolve(); await remote; });
  const traces = telemetry.store.listTraces();
  expect(traces).toHaveLength(1);
  const trace = telemetry.store.getTraceWaterfall(traces[0]!.traceId)!;
  expect(trace.spans).toHaveLength(2);
  const parent = trace.spans.find(span => span.name === 'ws.turn');
  const child = trace.spans.find(span => span.name === 'mcp.tool_call');
  expect(parent?.spanId).toBeTruthy();
  expect(child?.parentSpanId).toBe(parent!.spanId);
  expect(JSON.stringify(trace)).not.toContain(secret);
  expect(JSON.stringify(trace)).not.toContain(token);
  await bridge.revokeAndDrain(token);
  await telemetry.shutdown();
  repo.getRawDb().close();
});

it('导师 MCP 在会话命名空间中仅提供三个只读工具，拒绝跨题取数和回合外调用', async () => {
  const { tutorTools } = await import('../runtime/context/question-turns.js');
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo);
  const bridge = server.sessionToolBridge;
  const owner = { userId: 'u', sessionId: 'study:learning' };
  const { token, spec } = bridge.create(owner.userId, owner.sessionId,
    tutorTools.map(name => server.toolRegistry.get(name)!), { codeMode: 'off' });
  try {
    expect(spec.name).toBe('lexdistill-session');
    const init = await rpc(bridge, token, 'initialize',
      { protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'tutor',version:'1'} });
    const list = await rpc(bridge, token, 'tools/list', {}, init.sessionId);
    const tools = list.payload.result.tools as Array<{name:string;annotations:{readOnlyHint:boolean}}>;
    expect(tools.map(t => t.name).sort()).toEqual([...tutorTools].sort());
    expect(tools.every(t => t.annotations.readOnlyHint)).toBe(true);
    expect(bridge.canRequestTool(token, 'tutor_current_question')).toBe(true);
    expect(bridge.canRequestTool(token, 'elsewhere.tutor_current_question')).toBe(false);
    const call = async (name:string, args = {}) =>
      (await rpc(bridge, token, 'tools/call', {name, arguments:args}, init.sessionId)).payload.result;
    await server.questionTurns.run(owner, {
      language:'en',question:{kind:'QUESTION',surface:'What happened?',passage:'a'.repeat(6000)+'final line'},
    }, async () => {
      expect((await call('tutor_current_question')).content[0].text).toContain('What happened?');
      const lookup = await call('tutor_lookup_word', { query: 'happen' });
      expect(lookup.isError).not.toBe(true);
      expect(lookup.content[0].text).toContain('entries');
      expect(repo.getRawDb().query('SELECT COUNT(*) AS n FROM dictionary_search_history').get()).toEqual({ n: 0 });
      expect((await call('tutor_read_material', { offset: -1 })).isError).toBe(true);
      expect((await call('tutor_read_material', {offset:6000})).content[0].text).toContain('final line');
    });
    expect((await call('tutor_current_question')).isError).toBe(true);
    expect((await call('tutor_lookup_word', { query: 'happen' })).isError).toBe(true);
  } finally {
    await bridge.revokeAndDrain(token);
    repo.getRawDb().close();
  }
});

it('rediscovers tools on a new transport after DELETE without reviving a stale session or revoked token', async () => {
  const bridge = new SessionToolBridge({ resolveBaseUrl: () => 'http://localhost', execute: async () => ok({}) });
  const { token, health } = bridge.create('u', 's', []);
  const init = () => rpc(bridge, token, 'initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  });
  const remove = (id: string) => bridge.handleRequest(token, new Request('http://localhost', {
    method: 'DELETE', headers: { 'mcp-session-id': id },
  }));
  try {
    const first = await init();
    expect((await rpc(bridge, token, 'tools/list', {}, first.sessionId)).res.ok).toBe(true);
    expect((await remove(first.sessionId!)).ok).toBe(true);
    expect(health.hasDiscoveredClient).toBe(false);
    const second = await init();
    expect(second.res.status).toBe(200);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(health.hasDiscoveredClient).toBe(false);
    expect((await rpc(bridge, token, 'tools/list', {}, first.sessionId)).res.ok).toBe(false);
    expect((await rpc(bridge, token, 'tools/list', {}, second.sessionId)).res.ok).toBe(true);
    expect((await remove(first.sessionId!)).ok).toBe(false);
    expect(health.activeClients).toBe(1);
    expect(health.discoveries).toBe(2);
    expect(health.disconnects).toBe(1);
  } finally {
    await bridge.revokeAndDrain(token);
  }
  expect((await init()).res.status).toBe(404);
  expect(health.activeClients).toBe(0);
});


it('scoped direct MCP reads never ask the model to supply a learner identity', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const calls:unknown[] = [];
  const bridge = new SessionToolBridge({
    resolveBaseUrl: () => 'http://127.0.0.1',
    execute: async (_,args) => { calls.push(args); return ok([]); },
  });
  const { token } = bridge.create('owner','session',[new MistakesListTool(repo)]);
  const server = Bun.serve({ hostname:'127.0.0.1', port:0, fetch:req=>bridge.handleRequest(token,req) });
  const client = new Client({ name:'direct-probe', version:'1' },{ versionNegotiation:{mode:{pin:'2026-07-28'}} });
  try {
    await client.connect(new StreamableHTTPClientTransport(server.url));
    expect((await client.listTools()).tools[0]?.inputSchema.properties).not.toHaveProperty('userId');
    const call = (args:object) => client.callTool({name:'mistakes.list',arguments:{...args}});
    expect((await call({ userId:'other' })).isError).toBeTrue();
    expect((await call({ limit:2 })).isError).not.toBeTrue();
    expect(calls).toEqual([{limit:2,userId:'owner'}]);
  } finally {
    await client.close();
    await bridge.revokeAndDrain(token);
    await server.stop(true);
    repo.getRawDb().close();
  }
});

it('MCP 2026 clients discover and call scoped tools without a session header, then lose access on revoke', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const calls: string[] = [];
  const bridge = new SessionToolBridge({
    resolveBaseUrl: () => 'http://127.0.0.1',
    execute: async (_, args, ctx) => { calls.push(ctx.userId); return ok(args); },
  });
  const { token, health } = bridge.create('learner', 'turn', [new DictionaryLookupTool(repo)]);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => bridge.handleRequest(token, req) });
  const client = new Client({ name: 'lexdistill-probe', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', server.url));
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(['dictionary.lookup']);
    expect(transport.sessionId).toBeUndefined();
    expect(health.discoveries).toBe(1);
    const call = (args: Record<string, unknown>) => client.callTool({ name: 'dictionary.lookup', arguments: args });
    expect((await call({})).isError).toBe(true);
    expect(calls).toEqual([]);
    expect((await call({ language: 'ja', query: '猫' })).isError).not.toBe(true);
    expect(calls).toEqual(['learner']);
    await bridge.revokeAndDrain(token);
    expect(health.disconnects).toBe(1);
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
    await bridge.revokeAndDrain(token);
    await server.stop(true);
    repo.getRawDb().close();
  }
});
