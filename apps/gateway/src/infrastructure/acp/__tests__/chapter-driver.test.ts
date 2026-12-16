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
      protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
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
      const name = sessions.get(p.sessionId);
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
        tools: [{ name: 'echo', description: 'test', schema: {} } as never],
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
