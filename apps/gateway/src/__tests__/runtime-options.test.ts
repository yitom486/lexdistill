import { describe, expect, it } from 'bun:test';
import type { AcpClient } from '@yitom/acp-client';
import { clearRuntimeOptionsCacheForTest, getAgentRuntimeOptions } from '../runtime/router/runtime-options.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { ok } from '@lexdistill/shared';

describe('getAgentRuntimeOptions', () => {
  it('未知运行时如实返回空＋error，不抛；二次命中缓存', async () => {
    clearRuntimeOptionsCacheForTest();
    const first = await getAgentRuntimeOptions('no-such-runtime', {
      createClient: () => { throw new Error('未知或未注册的 ACP 运行时模板'); },
    });
    expect(first.models).toEqual([]);
    expect(first.efforts).toEqual([]);
    expect(typeof first.error).toBe('string');
    const second = await getAgentRuntimeOptions('no-such-runtime', {
      createClient: () => { throw new Error('不应第二次创建客户端'); },
    });
    expect(second).toEqual(first);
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
    clearRuntimeOptionsCacheForTest();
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
    clearRuntimeOptionsCacheForTest();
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
    clearRuntimeOptionsCacheForTest();
    const result = await getAgentRuntimeOptions('dialect-c', {
      createClient: () => fakeClient([]),
    });
    expect(result.models).toEqual([]);
    expect(result.efforts).toEqual([]);
    expect(result.error).toBeUndefined();
  });

  it('方括号变体：档位来自候选＋effortsVariant 标记（发前不误杀）', async () => {
    clearRuntimeOptionsCacheForTest();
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
    clearRuntimeOptionsCacheForTest();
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
    clearRuntimeOptionsCacheForTest();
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
    clearRuntimeOptionsCacheForTest();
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
  clearRuntimeOptionsCacheForTest();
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
