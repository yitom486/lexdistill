import { z } from 'zod';
import { ok } from '@lexdistill/shared';
import { AcpAdapterPool } from '../acp-adapter-pool.js';
import { SessionToolBridge } from '../../../runtime/mcp/session-tool-bridge.js';
import { describe, expect, it } from 'bun:test';
import { AcpClient, type AcpClientCallbacks } from '@yitom/acp-client';
import { AcpChapterDriver } from '../chapter-driver.js';
import { createRuntimeClient } from '../client.js';

// A separate local ACP process exercises the public SDK without credentials or model calls.
const fixture = `
let seq = 0, buf = '';
const pending = new Map(), sessions = new Map();
const send = payload => console.log(JSON.stringify({ jsonrpc: '2.0', ...payload }));
const reply = (id, result) => send({ id, result });
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  while (buf.includes('\\n')) {
    const i = buf.indexOf('\\n');
    const { id, method, params: p } = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (method === 'initialize') reply(id, {
      protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
    });
    else if (method === 'session/new') {
      const sessionId = 's' + ++seq;
      sessions.set(sessionId, p.mcpServers[0]?.name ?? 'chat');
      reply(id, { sessionId, configOptions: [{ id: 'target', category: 'model', name: 'Model', type: 'select',
        currentValue: 'a', options: [{ value: 'b', name: 'B' }] }] });
    } else if (method === 'session/set_config_option') {
      if (p.configId === 'target' && p.value === 'b') reply(id, { configOptions: [
        { id: 'depth', category: 'thought_level', name: 'Depth', type: 'select', currentValue: 'low',
          options: [{ value: 'high', name: 'High' }] },
      ] });
      else if (p.configId === 'depth' && p.value === 'high') reply(id, { configOptions: [] });
      else send({ id, error: { code: -32602, message: 'rejected' } });
    } else if (method === 'session/prompt') {
      if (p.prompt[0].text === 'other-error') {
        send({ id, error: { code: -32603, message: '429 usage text' } });
        continue;
      }
      if (p.prompt[0].text === 'limit') {
        send({ id, error: { code: 429, message: 'private account detail' } });
        continue;
      }
      const name = p.prompt[0].text === 'sizes' ? JSON.stringify(p.prompt.slice(1).map(block => [block.type,block.data.length,block.data.slice(0,4)])) : p.prompt[0].text === 'scan' ? JSON.stringify(p.prompt.slice(1)) : p.prompt[0].text === 'session' ? p.sessionId : sessions.get(p.sessionId);
      send({ method: 'session/update', params: { sessionId: p.sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: name },
      } } });
      if (p.prompt[0].text === 'wait') pending.set(p.sessionId, id);
      else reply(id, { stopReason: 'end_turn' });
    } else if (method === 'session/cancel') {
      const request = pending.get(p.sessionId);
      if (request) reply(request, { stopReason: 'cancelled' });
    } else if (method === 'session/close') reply(id, {});
    else if (id !== undefined) send({ id, error: { code: -32601, message: 'unsupported' } });
  }
});
`;

const config = {
  cwd: process.cwd(), model: 'b', poolSize: 2,
  mcpServersForWorker: (i: number) => [{
    type: 'http' as const, name: 'worker-' + i, url: 'http://127.0.0.1:1', tools: { submit: {} },
  }],
};

async function sdkFixture(_id: string, workspaceRoot: string, callbacks?: AcpClientCallbacks) {
  return new AcpClient({
    runtime: { id: 'fixture', name: 'fixture', description: '', requiredEnvKeys: [],
      command: process.execPath, args: ['-e', fixture] },
    workspaceRoot, callbacks: callbacks ?? {}, requestTimeoutMs: 2500,
  });
}

function open(model = 'b', effort = 'high') {
  return AcpChapterDriver.open({ ...config, model, effort }, sdkFixture);
}

describe('AcpClient model sessions', () => {
  it('discovers options, streams a single response and verifies cancellation in the interactive pool', async () => {
    const bridge = new SessionToolBridge({
      execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:1',
    });
    const pool = new AcpAdapterPool({ bridge, createClient: sdkFixture });
    try {
      const options = await pool.getRuntimeOptions('codex-native', { model: 'b' });
      expect(options.models.map(model => model.value)).toEqual(['b']);
      expect(options.efforts).toEqual(['high']);
      const session = await pool.get('codex-native').createSession({
        userId: 'test', sessionId: 'chat', model: 'b', effort: 'high',
      });
      if (!session.ok) throw session.error;
      const events = await Array.fromAsync(session.value.send({ message: 'go' }));
      expect(events).toEqual([{ type: 'TEXT_DELTA', delta: 'chat' }, { type: 'COMPLETED', finalOutput: 'chat' }]);
      const stream = session.value.send({ message: 'wait' })[Symbol.asyncIterator]();
      expect((await stream.next()).value).toMatchObject({ type: 'TEXT_DELTA' });
      expect((await session.value.interrupt()).ok).toBe(true);
      expect((await stream.next()).done).toBe(true);
      expect((await session.value.close()).ok).toBe(true);
    } finally {
      await pool.closeAll();
    }
  });

  it('waits for other runtimes when one fails to disconnect', async () => {
    const bridge = new SessionToolBridge({
      execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:1',
    });
    const pool = new AcpAdapterPool({ bridge });
    const slow = Promise.withResolvers<void>();
    pool.get('codex-native').shutdown = async () => { throw new Error('disconnect'); };
    pool.get('opencode').shutdown = () => slow.promise;
    let settled = false;
    const closing = pool.closeAll().finally(() => { settled = true; });
    void closing.catch(() => {});
    await Bun.sleep(1);
    const premature = settled;
    slow.resolve();
    await expect(closing).rejects.toThrow();
    expect(premature).toBe(false);
  });

  it('waits for the native client to discover the tools before returning a session', async () => {
    const bridge = new SessionToolBridge({
      execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:1',
    });
    const original = bridge.create.bind(bridge);
    const ready = Promise.withResolvers<void>();
    let waiting = false;
    bridge.create = (...args) => {
      const entry = original(...args);
      entry.health.waitForDiscovery = async () => { waiting = true; await ready.promise; };
      return entry;
    };
    const pool = new AcpAdapterPool({ bridge, createClient: sdkFixture });
    try {
      const opened = pool.get('codex-native').createSession({
        userId: 'test', sessionId: 'native', model: 'b',
        tools: [{
          name: 'echo', description: 'test', schema: z.object({}), location: 'SERVER',
          permission: 'READ', execute: async () => ok(null),
        }],
      });
      const deadline = Date.now() + 1000;
      while (!waiting && Date.now() < deadline) await Bun.sleep(5);
      ready.resolve();
      const result = await opened;
      expect(result.ok).toBe(true);
      expect(waiting).toBe(true);
    } finally {
      ready.resolve();
      await pool.closeAll();
    }
  });

  it('uses the SDK plugin and refuses unregistered runtimes before connecting', async () => {
    const client = await createRuntimeClient('codex-native', process.cwd());
    expect(client.runtimePlugin.id).toBe('codex-native');
    expect(client.runtimePlugin.transport).toBeDefined();
    expect(client.runtimePlugin.manifest.command).not.toContain('bunx');
    await client.disconnect();
    await expect(createRuntimeClient('unknown', process.cwd())).rejects.toThrow('未注册');
  });

  it('isolates MCP endpoints and cancels a single pending prompt with real SDK receipts', async () => {
    const driver = await open();
    try {
      const [a, b] = await Promise.all([driver.acquire(), driver.acquire()]);
      await expect(driver.acquire()).rejects.toThrow();
      const waiting = driver.ask(a, 'wait');
      expect(await driver.ask(b, 'go')).toEqual({ text: 'worker-1', stopReason: 'end_turn' });
      const deadline = Date.now() + 1000;
      let first = driver.drainEvents(a)[0];
      while (!first && Date.now() < deadline) {
        await Bun.sleep(5);
        first = driver.drainEvents(a)[0];
      }
      expect(first?.kind).toBe('turn_started');
      driver.cancel(a);
      driver.cancel(a);
      expect((await waiting).stopReason).toBe('cancelled');
      expect(await driver.ask(a, 'again')).toEqual({ text: 'worker-0', stopReason: 'end_turn' });
      await driver.finish(a);
      await expect(driver.ask(a, 'stale')).rejects.toThrow();
      await driver.finish(b);
    } finally {
      const report = await driver.close();
      expect(report.closeErrors).toEqual([]);
      expect(await driver.close()).toEqual(report);
    }
  });

  it('does not send a prompt when the requested effort is refused', async () => {
    const driver = await open('b', 'wrong');
    try {
      await expect(driver.acquire()).rejects.toThrow('思考深度');
    } finally {
      expect((await driver.close()).closeErrors).toEqual([]);
    }
  });

  it('rejects an unavailable model and releases the opened session', async () => {
    const driver = await open('wrong');
    try {
      await expect(driver.acquire()).rejects.toThrow('模型');
    } finally {
      expect((await driver.close()).closeErrors).toEqual([]);
    }
  });
});

function nativeApproval(sessionId: string, serverName: string, tool: string) {
  return {
    sessionId, mode: 'form', message: 'approve', signal: new AbortController().signal,
    params: {
      threadId: sessionId, turnId: 'active', serverName, mode: 'form',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: tool },
      requestedSchema: { type: 'object', properties: {} },
    },
  };
}

function beginTurn(callbacks: AcpClientCallbacks, sessionId: string) {
  callbacks.onNativeNotification!({
    sessionId, method: 'turn/started', params: { threadId: sessionId, turn: { id: 'active' } },
  });
}

it('limits native chapter approval to the active worker and exact tool, then revokes it', async () => {
  let callbacks: AcpClientCallbacks = {};
  const driver = await AcpChapterDriver.open(config, async (id, cwd, hooks) => {
    callbacks = hooks!;
    return sdkFixture(id, cwd, hooks);
  });
  try {
    const lease = await driver.acquire();
    const other = await driver.acquire();
    const request = nativeApproval('s1', 'worker-0', 'submit');
    const ask = callbacks.onElicitationRequest!;
    expect(ask).toBeFunction();
    beginTurn(callbacks, 's1');
    expect((await ask(request)).action).toBe('cancel');
    const reply = driver.ask(lease, 'wait');
    const otherReply = driver.ask(other, 'wait');
    beginTurn(callbacks, 's2');
    expect((await ask(request)).action).toBe('accept');
    expect((await ask(nativeApproval('s1', 'worker-1', 'submit'))).action).toBe('cancel');
    expect((await ask(nativeApproval('s1', 'worker-0', 'unexpected'))).action).toBe('cancel');
    expect((await ask({ ...request, signal: AbortSignal.abort() })).action).toBe('cancel');
    expect((await ask({ ...request, params: { ...request.params, turnId: 'old' } })).action).toBe('cancel');
    expect((await ask({ ...request, params: { ...request.params, requestedSchema: { type: 'object', properties: { password: {} } } } })).action).toBe('cancel');
    driver.cancel(lease);
    expect((await ask(request)).action).toBe('cancel');
    expect((await ask(nativeApproval('s2', 'worker-1', 'submit'))).action).toBe('accept');
    driver.cancel(other);
    await Promise.all([reply, otherReply]);
  } finally {
    await driver.close();
  }
});

it('routes native MCP approvals through the live session and its approval policy', async () => {
  let callbacks: AcpClientCallbacks = {};
  const bridge = new SessionToolBridge({
    execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:1',
  });
  const create = bridge.create.bind(bridge);
  bridge.create = (...args) => {
    const endpoint = create(...args);
    endpoint.health.discovered({});
    return endpoint;
  };
  const pool = new AcpAdapterPool({ bridge, createClient: async (id, cwd, hooks) => {
    callbacks = hooks!;
    return sdkFixture(id, cwd, hooks);
  } });
  try {
    for (const [id, policy] of [['s1', 'never'], ['s2', 'on-request']] as const) {
      const tool = {
        name: 'submit', description: 'submit', location: 'SERVER', permission: 'WRITE',
        schema: z.object({}), execute: async () => ok(null),
      } as const;
      const session = await pool.get('codex-native').createSession({
        userId: 'test', sessionId: id, model: 'b', approvalPolicy: policy, codeMode: 'off',
        tools: [tool, { ...tool, name: 'secret', permission: 'SENSITIVE' }],
      });
      if (!session.ok) throw session.error;
      const stream = session.value.send({ message: 'wait' })[Symbol.asyncIterator]();
      expect((await stream.next()).value).toMatchObject({ type: 'TEXT_DELTA' });
      beginTurn(callbacks, id);
      const ask = callbacks.onElicitationRequest!;
      const request = nativeApproval(id, 'lexdistill-session', 'submit');
      expect((await ask(nativeApproval(id, 'foreign', 'submit'))).action).toBe('cancel');
      expect((await ask(nativeApproval(id, 'lexdistill-session', 'secret'))).action).toBe('cancel');
      expect((await ask(nativeApproval(id, 'lexdistill-session', 'unknown'))).action).toBe('cancel');
      const approval = ask(request);
      if (policy === 'on-request') {
        const event = (await stream.next()).value;
        if (event?.type !== 'APPROVAL_REQUESTED') throw new Error('Missing approval');
        await session.value.submitApproval(event.approvalId, 'decline');
        expect((await approval).action).toBe('cancel');
        expect((await stream.next()).value).toMatchObject({ type: 'APPROVAL_RESOLVED' });
      } else {
        expect((await approval).action).toBe('accept');
      }
      expect((await session.value.interrupt()).ok).toBe(true);
      expect((await stream.next()).done).toBe(true);
      expect((await ask(request)).action).toBe('cancel');
      await session.value.close();
    }
  } finally {
    await pool.closeAll();
  }
});

it('keeps repair turns together but replaces the native session between chapters', async () => {
  const driver = await open();
  try {
    const lease = await driver.acquire();
    expect((await driver.ask(lease, 'session')).text).toBe('s1');
    expect((await driver.ask(lease, 'session')).text).toBe('s1');
    await driver.renew(lease);
    expect((await driver.ask(lease, 'session')).text).toBe('s2');
    await driver.finish(lease);
  } finally { expect((await driver.close()).closeErrors).toEqual([]); }
});

it('recognizes explicit 429 receipts without exposing provider text', async () => {
  const driver = await open();
  try {
    const lease = await driver.acquire();
    await expect(driver.ask(lease, 'limit')).rejects.toMatchObject({ code: 'E_ACP_RATE_LIMIT' });
    await driver.finish(lease);
  } finally { expect((await driver.close()).closeErrors).toEqual([]); }
});

it('only propagates terminal native quota errors for the current session and turn', async () => {
  let callbacks: AcpClientCallbacks = {};
  const driver = await AcpChapterDriver.open(config, async (id, cwd, hooks) => {
    callbacks = hooks!;
    return sdkFixture(id, cwd, hooks);
  });
  try {
    const lease = await driver.acquire();
    for (const [sessionId, turnId, willRetry, code] of [
      ['s1', 'active', false, 'E_ACP_RATE_LIMIT'],
      ['s1', 'previous', false, 'E_ACP_PROMPT'],
      ['s2', 'active', false, 'E_ACP_PROMPT'],
      ['s1', 'active', true, 'E_ACP_PROMPT'],
    ] as const) {
      const response = driver.ask(lease, 'other-error');
      beginTurn(callbacks, 's1');
      callbacks.onNativeNotification!({
        sessionId, method: 'error', params: {
          threadId: sessionId, turnId, willRetry, error: { codexErrorInfo: 'usageLimitExceeded' },
        },
      });
      await expect(response).rejects.toMatchObject({ code });
    }
    await driver.finish(lease);
  } finally { expect((await driver.close()).closeErrors).toEqual([]); }
});

it('sends ordered chapter image blocks to the SDK without leaking into the next prompt', async () => {
  const driver = await open();
  try {
    const lease = await driver.acquire();
    const pages = [1,2].map(n => ({ png: new Uint8Array([n]) }));
    const reply = await driver.ask(lease, 'scan', pages);
    expect(JSON.parse(reply.text)).toMatchObject(['AQ==','Ag=='].map(data => ({ type: 'image', mimeType: 'image/png', data })));
    expect((await driver.ask(lease, 'scan')).text).toBe('[]');
  } finally { await driver.close(); }
});

it('selects the published SDK before sending an oversized scan and preserves every page',async()=>{
  const dir=process.cwd();
  let starts=0, releases=0;
  const driver=await AcpChapterDriver.open({...config,model:'b',effort:'high'},async(...args)=>{
    starts++;
    return sdkFixture(...args);
  },{host:{executable:dir+'/not-a-host',cwd:dir,env:{}},released:()=>{releases++}});
  try {
    const lease=await driver.acquire();
    const pages=[1,2].map(n=>({png:new Uint8Array(4*1024*1024).fill(n)}));
    expect(starts).toBe(0);
    await driver.prepare(lease,'sizes',pages,new AbortController().signal);
    expect(starts).toBe(1);
    const reply=await driver.ask(lease,'sizes',pages);
    expect(JSON.parse(reply.text)).toEqual([['image',5592408,'AQEB'],['image',5592408,'AgIC']]);
    expect(await driver.ask(lease,'scan')).toEqual({stopReason:'end_turn',text:'[]'});
    expect(starts).toBe(1);
  }finally{
    expect((await driver.close()).closeErrors).toEqual([]);
    await driver.close();
    expect(releases).toBe(1);
  }
},15000);
