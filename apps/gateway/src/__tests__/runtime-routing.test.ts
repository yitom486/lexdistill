import { describe, expect, it } from 'bun:test';
import {
  listAgentRuntimes,
  resolveAgentRuntimeId,
  runtimeSupportsSessionTools,
  toUpstreamAcpRuntimeId,
} from '../runtime/router/runtime-catalog.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { ok } from '@lexdistill/shared';

describe('resolveAgentRuntimeId', () => {
  it('已知 id 原样；历史 agy / 上游 antigravity-cli 归一为 antigravity；仅空值使用默认，未知运行时拒绝', () => {
    expect(resolveAgentRuntimeId(undefined)).toBe('codex-native');
    expect(resolveAgentRuntimeId('')).toBe('codex-native');
    for (const id of ['nope', 'claude-native', 'unregistered-alias']) {
      expect(() => resolveAgentRuntimeId(id)).toThrow('未注册');
    }
    expect(resolveAgentRuntimeId('codex-native')).toBe('codex-native');
    expect(resolveAgentRuntimeId('codex-acp')).toBe('codex-native');
    expect(resolveAgentRuntimeId('deepseek')).toBe('deepseek');
    expect(resolveAgentRuntimeId('claude')).toBe('claude');
    expect(resolveAgentRuntimeId('antigravity')).toBe('antigravity');
    expect(resolveAgentRuntimeId('agy')).toBe('antigravity');
    expect(resolveAgentRuntimeId('antigravity-cli')).toBe('antigravity');
    expect(toUpstreamAcpRuntimeId('antigravity')).toBe('antigravity-cli');
    expect(toUpstreamAcpRuntimeId('agy')).toBe('antigravity-cli');
    expect(resolveAgentRuntimeId('custom')).toBe('custom');
  });
});

describe('listAgentRuntimes', () => {
  it('9 运行时齐全；codex 配置态为布尔；antigravity 取代 agy', () => {
    const runtimes = listAgentRuntimes();
    expect(runtimes.map(entry => entry.id)).toEqual(
      ['codex-native', 'claude', 'gemini', 'copilot', 'opencode', 'opencode-v2', 'cursor-cli', 'deepseek', 'antigravity']);
    expect(typeof runtimes.find(entry => entry.id === 'codex-native')?.configured).toBe('boolean');
    expect(runtimes.find(entry => entry.id === 'codex-native')?.supportTier).toBe('experimental');
    expect(runtimes.find(entry => entry.id === 'antigravity')?.supportTier).toBe('tier2-contract');
    expect(runtimes.find(entry => entry.id === 'antigravity')?.label).toBe('Antigravity');
  });

  it('能力开关：模型/思考深度一律走 ACP 探针（与会话同口径）', () => {
    const runtimes = listAgentRuntimes();
    expect(runtimes.find(entry => entry.id === 'codex-native')?.capabilities)
      .toEqual({ supportsHistory: true, supportsSessionTools: true });
    expect(runtimes.find(entry => entry.id === 'opencode')?.capabilities)
      .toEqual({ supportsHistory: true, supportsSessionTools: true });
    for (const entry of runtimes.filter(item => item.id !== 'codex-native' && item.id !== 'opencode')) {
      expect(entry.capabilities).toEqual({ supportsHistory: true, supportsSessionTools: false });
    }
  });

  it('固定工具任务门禁：已验证的原生 ChatGPT 和 opencode 放行；antigravity/未知/custom/缺席一律拦截', () => {
    expect(runtimeSupportsSessionTools('codex-native')).toBe(true);
    expect(runtimeSupportsSessionTools('codex-acp')).toBe(true);
    expect(runtimeSupportsSessionTools('opencode')).toBe(true);
    expect(runtimeSupportsSessionTools('antigravity')).toBe(false);
    expect(runtimeSupportsSessionTools('agy')).toBe(false);
    expect(runtimeSupportsSessionTools('claude')).toBe(false);
    expect(runtimeSupportsSessionTools('custom')).toBe(false);
    expect(runtimeSupportsSessionTools('nope')).toBe(false);
    expect(runtimeSupportsSessionTools(undefined)).toBe(false);
    expect(runtimeSupportsSessionTools('')).toBe(false);
  });
});

describe('AcpAdapterPool', () => {
  it('同 runtime 单例复用；异 runtime 隔离；custom 可建（连接前不读钥）；closeAll 可重复调用', async () => {
    const bridge = new SessionToolBridge({
      execute: async () => ok(null),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    });
    const pool = new AcpAdapterPool({ bridge, workspaceRoot: process.cwd() });
    expect(pool.get('deepseek')).toBe(pool.get('deepseek'));
    expect(pool.get('deepseek')).not.toBe(pool.get('claude'));
    expect(pool.get('custom')).toBe(pool.get('custom'));
    expect(await pool.getRuntimeQuota('custom')).toBeNull();
    await pool.closeAll('test');
    await pool.closeAll('test');
  });
});
