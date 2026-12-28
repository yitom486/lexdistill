import { DEFAULT_RUNTIME_REGISTRY } from '@yitom/acp-client';
import { readAcpProxySettings, buildAcpProxySpawnEnv } from '@yitom/acp-client/internal';
import { BusinessError } from '@lexdistill/shared';
import { DEFAULT_RUNTIME_ID, toUpstreamAcpRuntimeId } from '../../runtime/router/runtime-catalog.js';
import { modelOptions } from '../../runtime/router/runtime-options.js';
import { providerEnvironment } from '../acp/client.js';
import { TurnForgeClient } from './client.js';
import type { HostOptions } from './process.js';

// Keep the shipped registry in charge of executable discovery, proxy and vendor settings.
// Windows script shims require the SDK's platform launcher.
export function usesNative(id: string) {
  if (id === DEFAULT_RUNTIME_ID || id === 'custom') return true;
  if (process.platform === 'win32') return false;
  const name = toUpstreamAcpRuntimeId(id);
  if (name === 'deepseek') {
    // A user-selected alternative package needs the original SDK launcher.
    const launch = DEFAULT_RUNTIME_REGISTRY.get(name)?.spawn?.resolveCommand?.();
    const pkg = launch?.args[1] ?? '';
    return pkg.length <= 128 && /^@deepseek-ai\/dsh@[a-zA-Z0-9._+-]+$/.test(pkg);
  }
  return ['gemini', 'copilot', 'opencode', 'opencode-v2', 'claude', 'cursor-cli', 'antigravity-cli'].includes(
    name,
  );
}

export async function runtimeHost(host: HostOptions, id: string): Promise<HostOptions> {
  const plugin = DEFAULT_RUNTIME_REGISTRY.get(
    id === 'custom' ? DEFAULT_RUNTIME_ID : toUpstreamAcpRuntimeId(id),
  );
  if (!plugin) throw new BusinessError('E_ACP_RUNTIME_UNKNOWN', '未注册的运行时。', 'VALIDATION');
  const proxy = await readAcpProxySettings(host.env.ACP_DATA_DIR);
  const base = buildAcpProxySpawnEnv(proxy);
  const env = { ...host.env };
  const codex = id === DEFAULT_RUNTIME_ID || id === 'custom';
  const settings = codex ? undefined : plugin.spawn?.getSpawnEnv?.(proxy);
  for (const key of [...base.envRemove, ...(settings?.envRemove ?? [])]) delete env[key];
  Object.assign(env, base.env, settings?.env);
  if (id === 'custom') Object.assign(env, await providerEnvironment(host.env.ACP_DATA_DIR));
  if (codex) return { ...host, env };
  const spawn = plugin.spawn;
  if (spawn?.resolveBlocker?.())
    throw new BusinessError('E_ACP_LOGIN', '请先按运行时说明完成登录或配置。', 'AGENT_RUNTIME');
  const launch = spawn?.resolveCommand ? spawn.resolveCommand() : plugin.manifest;
  if (!launch) throw new BusinessError('E_ACP_MISSING', '找不到所选运行时的命令行程序。', 'AGENT_RUNTIME');
  await spawn?.beforeSpawn?.();
  return { ...host, env, plugin: { id: plugin.id, command: launch.command, args: launch.args } };
}

export async function probePlugin(host: HostOptions, model: string | undefined, signal: AbortSignal) {
  const client = new TurnForgeClient(host, {
    onLog() {},
    onStderrLine() {},
    onSessionUpdate() {},
    onPermissionRequest: async () => ({ outcome: 'cancelled' }),
  });
  try {
    const opened = await client.createSession({ signal, selection: { ephemeral: true } });
    if (!opened.ok) {
      if (opened.error.code === 'E_ACP_CLOSE')
        throw new BusinessError('E_ACP_CLOSE', '未确认模型探针已退出。', 'AGENT_RUNTIME');
      return { models: [], efforts: [], error: opened.error.message };
    }
    const handle = opened.value;
    const abort = () => {
      void client.disconnect().catch(() => undefined);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      return await modelOptions(handle, model?.trim() ?? '');
    } finally {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted && !(await handle.delete?.())?.ok)
        throw new BusinessError('E_ACP_CLOSE', '探针关闭未获确认。', 'AGENT_RUNTIME');
    }
  } finally {
    await client.disconnect();
  }
}
