import { describe, expect, it } from 'bun:test';
import type { AcpClient } from '@yitom/acp-client';
import { RuntimeOptionsCache, getAgentRuntimeOptions } from '../runtime/router/runtime-options.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { ok } from '@lexdistill/shared';

it('routes oversized outline input to the selected SDK before starting a native worker',async()=>{
  const selected:string[]=[];
  const bridge=new SessionToolBridge({execute:async()=>ok(null),resolveBaseUrl:()=>'http://127.0.0.1:9'});
  const pool=new AcpAdapterPool({bridge,createClient:async id=>{
    selected.push(id);
    throw new Error('fixture refuses connection');
  }});
  pool.attachNativeHost('/missing-native-agent',{PATH:'/empty'});
  try{
    const adapter=pool.forBatch('opencode');
    const opts={userId:'test',sessionId:'toc',ephemeral:true,tools:[]};
    const large=await adapter.createSession({...opts,imageInput:{images:2,bytes:9*1024*1024}});
    expect(large.ok).toBeFalse();
    expect(selected).toEqual(['opencode']);
    const small=await adapter.createSession({...opts,imageInput:{images:2,bytes:512}});
    expect(small.ok).toBeFalse();
    expect(selected).toEqual(['opencode']);
  }finally{await pool.closeAll();}
});

describe('getAgentRuntimeOptions', () => {
  it('未知运行时如实返回空＋error，不抛；二次命中缓存', async () => {

    let calls = 0;
    const cache = new RuntimeOptionsCache({
      createClient: () => { calls++; throw new Error('未知或未注册的 ACP 运行时模板'); },
    });
    const first = await cache.get('no-such-runtime');
    expect(first.models).toEqual([]);
    expect(first.efforts).toEqual([]);
    expect(typeof first.error).toBe('string');
    expect(await cache.get('no-such-runtime')).toEqual(first);
    expect(calls).toBe(1);
    await cache.close();
  });
});

it('显式选中的模型被拒绝时不以默认模型的档位冒充', async () => {
  const client = {
    connect: async () => ({ ok: true }),
    createSession: async () => ({ ok: true, value: {
      configOptions: [{ configId: 'effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }] }],
      setConfigOption: async () => ({ ok: false, error: { message: 'sensitive' } }),
    } }),
    disconnect: async () => {},
  } as unknown as AcpClient;
  const result = await getAgentRuntimeOptions('reject-model', { createClient: () => client }, { model: 'selected' });
  expect(result.error).toContain('模型');
  expect(result.error).not.toContain('sensitive');
  expect(result.efforts).toEqual([]);
});

describe('getAgentRuntimeOptions 方言委托', () => {
  const fakeClient = (configOptions: unknown): AcpClient => ({
    connect: async () => ({ ok: true as const, value: { status: 'connected', init: {} } }),
    createSession: async () => ({
      ok: true as const,
      value: { sessionId: 'probe', configOptions },
    }),
    disconnect: async () => undefined,
  }) as unknown as AcpClient;

  it('configId＋连字符 effort 方言命中（旧手搓 id 精确匹配会漏）', async () => {

    const result = await getAgentRuntimeOptions('dialect-a', {
      createClient: () => fakeClient([
        { configId: 'model', name: 'Model', options: [{ value: '6.1 Sol', name: '6.1 Sol' }] },
        { configId: 'reasoning-effort', name: 'Effort', options: [{ value: 'xhigh', name: 'Xhigh' }] },
      ]),
    });
    expect(result.models).toEqual([{ value: '6.1 Sol', label: '6.1 Sol' }]);
    expect(result.efforts).toEqual(['xhigh']);
    expect(result.error).toBeUndefined();
  });

  it('id 字段变体＋category 定位命中', async () => {

    const result = await getAgentRuntimeOptions('dialect-b', {
      createClient: () => fakeClient([
        { id: 'model', options: [{ value: 'm1' }] },
        { configId: 'picker', category: 'model', options: [{ value: 'm2', name: 'M2' }] },
      ]),
    });
    // category 优先于 configId 命中（SDK 规则），取到 M2
    expect(result.models).toEqual([{ value: 'm2', label: 'M2' }]);
  });

  it('空 configOptions 如实回空列表（非失败，无 error）', async () => {

    const result = await getAgentRuntimeOptions('dialect-c', {
      createClient: () => fakeClient([]),
    });
    expect(result.models).toEqual([]);
    expect(result.efforts).toEqual([]);
    expect(result.error).toBeUndefined();
  });

  it('方括号变体：档位来自候选＋effortsVariant 标记（发前不误杀）', async () => {

    const result = await getAgentRuntimeOptions('dialect-d', {
      createClient: () => fakeClient([
        {
          configId: 'model', category: 'model', currentValue: 'm[reasoning_effort=low]',
          options: [{ value: 'm[reasoning_effort=low]', name: 'L' }, { value: 'm[reasoning_effort=high]', name: 'H' }],
        },
      ]),
    });
    expect(result.efforts).toEqual(['low', 'high']);
    expect(result.effortsVariant).toBe(true);
  });

  it('按模型级联：设模型后读刷新表（OpenCode effort 案）', async () => {

    const initial = [
      { configId: 'model', category: 'model', currentValue: 'base-a', options: [{ value: 'base-a' }, { value: 'base-b' }] },
    ];
    const refreshed = [
      { configId: 'model', category: 'model', currentValue: 'base-b', options: [{ value: 'base-a' }, { value: 'base-b' }] },
      { configId: 'effort', category: 'thought_level', options: [{ value: 'xhigh' }, { value: 'low' }] },
    ];
    const seen: Array<{ id: string; value: string }> = [];
    const cascading = {
      connect: async () => ({ ok: true as const, value: { status: 'connected', init: {} } }),
      createSession: async () => ({
        ok: true as const,
        value: {
          sessionId: 'probe',
          configOptions: initial,
          setConfigOption: async (id: string, value: string) => {
            seen.push({ id, value });
            return { ok: true as const, value: { configOptions: refreshed } };
          },
        },
      }),
      disconnect: async () => undefined,
    } as unknown as AcpClient;
    const result = await getAgentRuntimeOptions('cascade-a', { createClient: () => cascading }, { model: 'base-b' });
    // 模型用初始表 id 设置，档位读刷新表
    expect(seen).toEqual([{ id: 'model', value: 'base-b' }]);
    expect(result.models.map(m => m.value)).toEqual(['base-a', 'base-b']);
    expect(result.efforts).toEqual(['xhigh', 'low']);
    expect(result.error).toBeUndefined();
  });

  it('跨运行时模型防污染：请求不存在的模型时不抛异常、保留真实模型列表、拒绝展示其他模型的档位', async () => {

    const initial = [
      { configId: 'model', category: 'model', currentValue: 'base-a', options: [{ value: 'base-a' }, { value: 'base-b' }] },
      { configId: 'effort', category: 'thought_level', options: [{ value: 'medium' }] },
    ];
    let setConfigCalled = false;
    const client = {
      connect: async () => ({ ok: true as const, value: { status: 'connected', init: {} } }),
      createSession: async () => ({
        ok: true as const,
        value: {
          sessionId: 'probe',
          configOptions: initial,
          setConfigOption: async () => {
            setConfigCalled = true;
            return { ok: false as const, error: { message: 'unknown model' } };
          },
        },
      }),
      disconnect: async () => undefined,
    } as unknown as AcpClient;
    const result = await getAgentRuntimeOptions('opencode-probe', { createClient: () => client }, { model: 'gpt-6.1-sol' });
    expect(setConfigCalled).toBe(false);
    expect(result.models.map(m => m.value)).toEqual(['base-a', 'base-b']);
    expect(result.efforts).toEqual([]);
    expect(result.error).toContain('模型');
  });
});

describe('AcpAdapterPool.getRuntimeOptions custom', () => {
  it('未配置 时如实回空＋error，不 spawn（离线可跑）', async () => {

    const bridge = new SessionToolBridge({
      execute: async () => ok(null),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    });
    const pool = new AcpAdapterPool({ bridge, workspaceRoot: process.cwd() });
    const result = await pool.getRuntimeOptions('custom');
    expect(result.models).toEqual([]);
    expect(result.efforts).toEqual([]);
    expect(typeof result.error).toBe('string');
    await pool.closeAll('test');
  });
});

it('returns capability after model selection and never upgrades missing evidence', async () => {

  const createClient = () => {
    let selected = '';
    return {
      connect: async () => ({ ok: true }),
      createSession: async () => ({ ok: true, value: {
        setConfigOption: async (_id: string, model: string) => { selected = model; return { ok: true }; },
        get capabilities() { return { audioPromptSupport: selected || undefined }; },
      } }),
      disconnect: async () => {},
    } as unknown as AcpClient;
  };
  for (const model of ['supported', 'unsupported', 'transport-unavailable', ''] as const) {
    const result = await getAgentRuntimeOptions('audio-test', { createClient }, { model });
    expect(result.audioPromptSupport).toBe(model || 'unknown');
  }
});

function probePool(label: string, gate = Promise.resolve()) {
  let created = 0;
  let disconnected = 0;
  const bridge = new SessionToolBridge({ execute: async () => ok(null), resolveBaseUrl: () => 'http://127.0.0.1:9' });
  const pool = new AcpAdapterPool({ bridge, createClient: async () => {
    const call = ++created;
    await gate;
    return {
      connect: async () => ({ ok: true }),
      createSession: async () => ({ ok: true, value: {
        sessionId: 'session-' + call,
        close: async () => ({ok:true}),
        configOptions: [{ configId: 'model', options: [{ value: 'a', name: label + call }, { value: 'b' }] }],
        setConfigOption: async () => ({ ok: true }),
      }}),
      disconnect: async () => { disconnected++; },
    } as unknown as AcpClient;
  }});
  return { pool, counts: () => [created, disconnected] };
}

it('retires the old provider transport before changing credentials, fences re-entry and leaves other runtimes alone', async () => {
  const {pool,counts} = probePool('provider');
  const input = {sessionId:'task',userId:'tester'};
  const original = pool.get('custom');
  const separate = pool.get('codex-native');
  try {
    const first = await original.createSession(input);
    expect(first.ok).toBeTrue();
    if (!first.ok) throw first.error;
    await first.value.close();
    const saved = await pool.changeProvider(async () => {
      expect(counts()).toEqual([1,1]);
      expect(() => pool.get('custom')).toThrow();
      expect((await original.createSession(input)).ok).toBeFalse();
      return true;
    });
    expect(saved).toBeTrue();
    expect(pool.get('codex-native')).toBe(separate);
    const second = await pool.get('custom').createSession(input);
    expect(second.ok).toBeTrue();
    if (second.ok) await second.value.close();
    await pool.changeProvider(async () => {});
    expect(counts()).toEqual([2,2]);
  } finally { await pool.closeAll(); }
});

it('rejects a provider change while a custom session is opening', async () => {
  const gate = Promise.withResolvers<void>();
  const {pool} = probePool('busy',gate.promise);
  const creating = pool.get('custom').createSession({sessionId:'opening',userId:'tester'});
  let changed = false;
  try {
    await expect(pool.changeProvider(async () => { changed = true; })).rejects.toMatchObject({code:'E_PROVIDER_BUSY'});
    expect(changed).toBeFalse();
  } finally {
    gate.resolve();
    const opened = await creating;
    if (opened.ok) await opened.value.close();
    await pool.closeAll();
  }
});

it('shares only identical concurrent model probes within the same gateway', async () => {
  const a = probePool('first');
  const b = probePool('second');
  try {
    const get = (model: string) => a.pool.getRuntimeOptions('codex-native', { model });
    const [first, same] = await Promise.all([get('a'), get('a')]);
    expect(a.counts()).toEqual([1, 1]);
    expect(same).toEqual(first);
    expect(await get('a')).toEqual(first);
    await get('b');
    expect(a.counts()).toEqual([2, 2]);
    const other = await b.pool.getRuntimeOptions('codex-native', { model: 'a' });
    expect(other.models[0]?.label).toBe('second1');
  } finally { await Promise.all([a.pool.closeAll(), b.pool.closeAll()]); }
});

it('keeps a coalesced native model probe alive only while callers are waiting', async () => {
  const signals:AbortSignal[]=[];
  const read=Promise.withResolvers<void>();
  const cache=new RuntimeOptionsCache({
    createClient(){throw new Error('unexpected fallback')},
    nativeOptions:async(_runtime,_model,signal)=>{
      signals.push(signal);
      await read.promise;
      return {models:[{value:'first',label:'First'}],efforts:[]};
    },
  });
  const a=new AbortController(), b=new AbortController();
  const request=(signal:AbortSignal)=>cache.get('codex-native',{signal});
  const first=request(a.signal),second=request(b.signal);
  try {
    a.abort();
    expect(signals[0]?.aborted).toBe(false);
    expect((await first).models).toEqual([]);
    b.abort();
    expect(signals[0]?.aborted).toBe(true);
    const replacement=cache.get('codex-native');
    expect(signals.length).toBe(2);
    read.resolve();
    expect((await second).models).toEqual([]);
    expect((await replacement).models[0]?.value).toEqual('first');
  } finally {
    read.resolve();
    await cache.close();
  }
});

it('drains an outstanding model probe and discards its result on shutdown', async () => {
  const gate = Promise.withResolvers<void>();
  const a = probePool('closing', gate.promise);
  const request = a.pool.getRuntimeOptions('codex-native');
  let closed = false;
  const shutdown = a.pool.closeAll().then(() => { closed = true; });
  await Bun.sleep(1);
  const premature = closed;
  gate.resolve();
  const result = await request;
  await shutdown;
  expect(premature).toBe(false);
  expect(result.error).toBeDefined();
  expect(result.models).toEqual([]);
  expect(a.counts()).toEqual([1, 1]);
});

it('rejects stale provider results without evicting the replacement probe', async () => {
  const gate = Promise.withResolvers<void>();
  const a = probePool('credential', gate.promise);
  const old = a.pool.getRuntimeOptions('custom');
  a.pool.invalidateProviderOptions();
  const fresh = a.pool.getRuntimeOptions('custom');
  gate.resolve();
  try {
    expect((await old).models).toEqual([]);
    expect((await fresh).models[0]?.label).toBe('credential2');
    expect(await a.pool.getRuntimeOptions('custom')).toEqual(await fresh);
    expect(a.counts()).toEqual([2, 2]);
  } finally { await a.pool.closeAll(); }
});
