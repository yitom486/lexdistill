import { describe, expect, it } from 'bun:test';
import { AcpAdapter, AcpAgentSession, promptImagesFromAttachments, resolveAgentFirstMessage } from '../acp-adapter.js';
import type { AcpClientLike, AcpSessionHandleLike } from '../acp-adapter.js';

function trackHandle(configOptions: unknown, failIds: string[] = []): AcpSessionHandleLike & { calls: Array<{ id: string; value: string | boolean }> } {
  const calls: Array<{ id: string; value: string | boolean }> = [];
  return {
    sessionId: 'acp-sess-cfg',
    close: async () => ({ ok: true as const }),
    configOptions,
    prompt: async () => ({ ok: true as const, value: 'DONE' }),
    setConfigOption: async (id: string, value: string | boolean) => {
      calls.push({ id, value });
      if (failIds.includes(id)) return { ok: false as const, error: { code: 'E_UNKNOWN_OPTION', message: `unknown config option: ${id}` } };
      return { ok: true as const, value: 'ok' };
    },
    calls,
  };
}

function makeAdapter(handle: AcpSessionHandleLike, describeConfigIds?: (configOptions: unknown) => { model: string | null; effort: string | null }, resolveThinkingModelId?: (configOptions: unknown, effort: string, modelHint?: string) => { configId: string; value: string } | null): AcpAdapter {
  const client: AcpClientLike = {
    connect: async () => ({ ok: true as const, value: {} }),
    createSession: async () => ({ ok: true as const, value: handle }),
    disconnect: async () => undefined,
  };
  return new AcpAdapter({
    createClient: () => client,
    buildMcpServers: () => [],
    ...(describeConfigIds ? { describeConfigIds } : {}),
    ...(resolveThinkingModelId ? { resolveThinkingModelId } : {}),
  });
}

const SESSION_OPTS = { sessionId: 's1', userId: 'u1', model: 'm-x', effort: 'high' };

describe('resolveAgentFirstMessage（ACP 首消息前置唯一口径）', () => {
  it('非 ACP 会话原样返回（具原生 systemPrompt 能力的通路走原生通道）', () => {
    const session = { sessionId: 's' } as never;
    expect(resolveAgentFirstMessage(session, '你是批改员', '开始')).toBe('开始');
  });

  it('ACP 会话前置非空身份；空身份不加料', () => {
    const handle = { sessionId: 'a', prompt: async () => ({ ok: true as const, value: '' }) };
    const session = new AcpAgentSession('s', 'acp-1', handle as never, [], undefined, undefined);
    expect(resolveAgentFirstMessage(session, '你是批改员', '开始')).toBe('你是批改员\n\n开始');
    expect(resolveAgentFirstMessage(session, '  ', '开始')).toBe('开始');
  });
});

describe('promptImagesFromAttachments（扫描页 → ACP 图片块）', () => {
  it('PNG 字节转 base64＋image/png；空附件丢弃', () => {
    const images = promptImagesFromAttachments([
      { png: new Uint8Array([137, 80, 78, 71]) },
      { png: new Uint8Array(0) },
    ]);
    expect(images).toEqual([
      { data: Buffer.from([137, 80, 78, 71]).toString('base64'), mimeType: 'image/png' },
    ]);
  });

  it('缺席/空数组回空（纯文字轮不带图片块）', () => {
    expect(promptImagesFromAttachments(undefined)).toEqual([]);
    expect(promptImagesFromAttachments([])).toEqual([]);
  });
});

describe('AcpAdapter 建会话 configId 发现与配置校验', () => {
  it('用发现的真实 id 设置（连字符方言），成功无警告', async () => {
    const handle = trackHandle([{ configId: 'reasoning-effort', options: [{ value: 'high' }] }]);
    const adapter = makeAdapter(handle, () => ({ model: 'model', effort: 'reasoning-effort' }));
    const res = await adapter.createSession({ ...SESSION_OPTS });
    expect(res.ok).toBe(true);
    expect(handle.calls).toEqual([
      { id: 'model', value: 'm-x' },
      { id: 'reasoning-effort', value: 'high' },
    ]);
    if (res.ok) {
      expect((res.value as AcpAgentSession).drainSetupWarnings()).toEqual([]);
    }
    await adapter.shutdown('test');
  });

  it('无独立档位且没有匹配变体时拒绝', async () => {
    const handle = trackHandle([{ configId: 'model', options: [{ value: 'm-x' }] }]);
    const adapter = makeAdapter(handle, () => ({ model: 'model', effort: null }));
    const res = await adapter.createSession({ ...SESSION_OPTS });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_ACP_EFFORT' } });
    await adapter.shutdown('test');
  });

  it('模型被拒绝时禁止默认发送', async () => {
    const handle = trackHandle([], ['model', 'reasoning_effort']);
    const adapter = makeAdapter(handle);
    const res = await adapter.createSession({ ...SESSION_OPTS });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_ACP_MODEL' } });
    await adapter.shutdown('test');
  });

  it('无注入器：回落 legacy id（model/reasoning_effort，旧单测行为不变）', async () => {
    const handle = trackHandle([]);
    const adapter = makeAdapter(handle);
    const res = await adapter.createSession({ ...SESSION_OPTS });
    expect(res.ok).toBe(true);
    expect(handle.calls).toEqual([
      { id: 'model', value: 'm-x' },
      { id: 'reasoning_effort', value: 'high' },
    ]);
    await adapter.shutdown('test');
  });

  it('变体路：档位改写模型 id，跳过独立设置（如下游同款）', async () => {
    const handle = trackHandle([{ configId: 'model' }]);
    const adapter = makeAdapter(
      handle,
      () => ({ model: 'model', effort: null }),
      () => ({ configId: 'model', value: 'm[reasoning_effort=high]' }),
    );
    const res = await adapter.createSession({ ...SESSION_OPTS });
    expect(res.ok).toBe(true);
    // 模型先行（刷新级联表），再以变体 id 改写（档位编码进模型设置）
    expect(handle.calls).toEqual([
      { id: 'model', value: 'm-x' },
      { id: 'model', value: 'm[reasoning_effort=high]' },
    ]);
    if (res.ok) {
      expect((res.value as AcpAgentSession).drainSetupWarnings()).toEqual([]);
    }
    await adapter.shutdown('test');
  });

  it('变体不可解析时拒绝', async () => {
    const handle = trackHandle([{ configId: 'model' }]);
    const adapter = makeAdapter(
      handle,
      () => ({ model: 'model', effort: null }),
      () => null,
    );
    const res = await adapter.createSession({ sessionId: 's1', userId: 'u1', effort: 'high' });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_ACP_EFFORT' } });
    await adapter.shutdown('test');
  });

  it('级联刷新：模型设置回执带出 effort 表，档位随新表直设（OpenCode 案）', async () => {
    const refreshed = [
      { configId: 'model', category: 'model', currentValue: 'm-spark', options: [{ value: 'm-spark' }] },
      { configId: 'effort', category: 'thought_level', options: [{ value: 'minimal' }, { value: 'xhigh' }] },
    ];
    const base = trackHandle([{ configId: 'model', category: 'model', options: [{ value: 'm-spark' }] }]);
    const cascadeCalls = base.calls;
    const originalSet = base.setConfigOption;
    const handle: AcpSessionHandleLike = {
      ...base,
      setConfigOption: async (id: string, value: string | boolean) => {
        const res = await originalSet(id, value);
        if (id === 'model' && res.ok) {
          return { ok: true as const, value: { configOptions: refreshed } };
        }
        return res;
      },
    };
    const adapter = makeAdapter(
      handle,
      (configOptions) => {
        const table = Array.isArray((configOptions as { configOptions?: unknown })?.configOptions)
          ? (configOptions as { configOptions?: unknown }).configOptions
          : configOptions;
        const list = table as Array<{ configId?: string; category?: string }>;
        const effort = Array.isArray(list)
          ? list.find(item => item?.configId === 'effort' || item?.category === 'thought_level')
          : undefined;
        return { model: 'model', effort: effort ? 'effort' : null };
      },
    );
    const res = await adapter.createSession({ sessionId: 's1', userId: 'u1', model: 'm-spark', effort: 'xhigh' });
    expect(res.ok).toBe(true);
    // 模型先行，档位按刷新后表的 effort id 直设
    expect(cascadeCalls).toEqual([
      { id: 'model', value: 'm-spark' },
      { id: 'effort', value: 'xhigh' },
    ]);
    if (res.ok) {
      expect((res.value as AcpAgentSession).drainSetupWarnings()).toEqual([]);
    }
    await adapter.shutdown('test');
  });

  it('openReport 异常与 codeMode/mcpHealth 透传：恢复回退或 MCP 未接受均写入 setupWarnings', async () => {
    let capturedCreateOpts: Record<string, unknown> | undefined;
    const handle: AcpSessionHandleLike = {
      ...trackHandle([]),
      openReport: {
        sessionRestored: false,
        mcpStatus: 'not_accepted',
      },
    };
    const client: AcpClientLike = {
      connect: async () => ({ ok: true as const, value: {} }),
      createSession: async (opts) => {
        capturedCreateOpts = opts as unknown as Record<string, unknown>;
        return { ok: true as const, value: handle };
      },
      disconnect: async () => undefined,
    };
    const fakeHealth = { tag: 'health-1' };
    const adapter = new AcpAdapter({
      createClient: () => client,
      buildMcpServers: () => [{ name: 'lexdistill-session', url: 'http://127.0.0.1/mcp/st-1' }],
      resolveMcpHealth: () => fakeHealth,
    });
    const fakeTool = { name: 't.echo', description: 'echo' } as never;
    const res = await adapter.createSession({
      sessionId: 's-rep',
      userId: 'u1',
      resumeThreadId: 'old-thread',
      restorePolicy: 'restore-or-create',
      tools: [fakeTool],
    });
    expect(res.ok).toBe(true);
    expect(capturedCreateOpts?.['restorePolicy']).toBe('restore-or-create');
    expect(capturedCreateOpts?.['codeMode']).toBe('on');
    expect(capturedCreateOpts?.['mcpHealth']).toBe(fakeHealth);
    expect(capturedCreateOpts?.['suppressReplayUpdates']).toBe(true);
    if (res.ok) {
      const warnings = (res.value as AcpAgentSession).drainSetupWarnings();
      expect(warnings.some(w => w.includes('原会话恢复失败'))).toBe(true);
      expect(warnings.some(w => w.includes('未接受会话 MCP'))).toBe(true);
    }
    await adapter.shutdown('test');
  });
});

it('requires positive evidence for restore-only and closes any unverified handle before configuration', async () => {
  for (const [sessionId, sessionRestored] of [['new', true], ['requested', false], ['requested', undefined], ['requested', true]] as const) {
    const handle = trackHandle([]);
    let closes = 0;
    const adapter = makeAdapter({
      ...handle, sessionId,
      ...(sessionRestored === undefined ? {} : { openReport: { sessionRestored } }),
      close: async () => { ++closes; return { ok: true }; },
    });
    try {
      const result = await adapter.createSession({
        ...SESSION_OPTS, resumeThreadId: 'requested', restorePolicy: 'restore-only',
      });
      if (sessionId === 'requested' && sessionRestored) {
        expect(result.ok).toBe(true);
        expect(closes).toBe(0);
      } else {
        expect(result).toMatchObject({ ok: false, error: { code: 'E_ACP_RESTORE_UNCONFIRMED' } });
        expect(handle.calls).toHaveLength(0);
        expect(closes).toBe(1);
      }
    } finally {
      await adapter.shutdown();
    }
    expect(closes).toBe(1);
  }
});
