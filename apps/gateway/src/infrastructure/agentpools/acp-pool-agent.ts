import { mkdirSync, writeFileSync } from 'node:fs';
import {
  DEFAULT_RUNTIME_REGISTRY,
  type AcpRuntimePlugin,
} from '@yitom/acp-client';
import {
  buildCustomProviderConfigToml,
  buildCustomProviderSpawnEnv,
  getAcpProviderCodexHome,
  readAcpProxySettings,
  buildAcpProxySpawnEnv,
  getDefaultAgentDataDir,
  readStoredAcpProvider,
} from '@yitom/acp-client/internal';
import { join } from 'node:path';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import { localCodexRuntime } from '../acp/acp-adapter-pool.js';
import { toUpstreamAcpRuntimeId } from '../../runtime/router/runtime-catalog.js';

export interface AcpPoolAgentSpec {
  program: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  model?: string | undefined;
}

/**
 * agentpools ACP agent 接线（网关唯一口径）：运行时启动信息全部取自 acp-client，
 * 业务侧不分支厂商。新增 Agent 只需在 acp-client 注册插件，
 * 网关零改动（符合“改 acp-client 就同步”的目标）。
 *
 * - 模板 command/args 取 DEFAULT_RUNTIME_REGISTRY plugin.manifest；plugin.spawn.resolveCommand 覆写优先
 *   （绝对路径透传，null＝CLI 未安装直接判停）；
 * - resolveBlocker 非空（缺 Key 等）直接判停，不触达 spawn；
 * - env＝进程环境＋代理/运行时 spawn 环境（envRemove 剔除）；
 * - codex-acp 沿用本地 pin（与聊天池同一发行版，不赌 bunx @latest）；
 * - custom 走隔离 CODEX_HOME＋Key（与聊天池同链路）。
 */
export async function resolveAcpPoolAgent(
  runtimeId: string,
  opts: { cwd: string; model?: string | undefined },
): Promise<Result<AcpPoolAgentSpec, BusinessError>> {
  if (runtimeId === 'custom') return resolveCustomPoolAgent(opts);
  const upstreamId = toUpstreamAcpRuntimeId(runtimeId);
  const plugin = DEFAULT_RUNTIME_REGISTRY.get(upstreamId);
  if (!plugin) {
    return err(new BusinessError('E_ACP_RUNTIME_UNKNOWN', `未知或未注册的 ACP 运行时模板: ${runtimeId}`, 'VALIDATION'));
  }
  const info = plugin.manifest;
  const blocker = safeBlocker(plugin);
  if (blocker) return err(new BusinessError('ACP_SPAWN_ERROR', blocker, 'AGENT_RUNTIME'));
  await safeBeforeSpawn(plugin);
  if (upstreamId === 'codex-acp') {
    const local = localCodexRuntime();
    if (local) {
      return ok({
        program: local.command,
        args: [...local.args],
        env: await spawnEnvFor(plugin),
        cwd: opts.cwd,
        ...(opts.model ? { model: opts.model } : {}),
      });
    }
  }
  let override: { command: string; args: string[] } | null | undefined;
  try {
    override = plugin.spawn?.resolveCommand?.();
  } catch {
    override = undefined;
  }
  if (override === null) {
    return err(new BusinessError('ACP_SPAWN_ERROR', `运行时 CLI 未安装: ${runtimeId}`, 'AGENT_RUNTIME'));
  }
  return ok({
    program: override?.command ?? info.command,
    args: [...(override?.args ?? info.args)],
    env: await spawnEnvFor(plugin),
    cwd: opts.cwd,
    ...(opts.model ? { model: opts.model } : {}),
  });
}

function safeBlocker(plugin: AcpRuntimePlugin): string | null {
  try {
    return plugin.spawn?.resolveBlocker?.() ?? null;
  } catch {
    return null;
  }
}

async function safeBeforeSpawn(plugin: AcpRuntimePlugin): Promise<void> {
  try {
    await plugin.spawn?.beforeSpawn?.();
  } catch {
    // 预检副作用失败不拦（连接期同款防御性回落）。
  }
}

async function spawnEnvFor(plugin: AcpRuntimePlugin): Promise<Record<string, string>> {
  let proxyEnv: Record<string, string> = {};
  let envRemove: string[] = [];
  try {
    const storedProxy = await readAcpProxySettings(getDefaultAgentDataDir());
    const proxy = buildAcpProxySpawnEnv(storedProxy);
    const base = plugin.spawn?.getSpawnEnv?.(storedProxy) ?? proxy;
    proxyEnv = {};
    for (const [key, value] of Object.entries(base.env ?? {})) {
      if (typeof value === 'string') proxyEnv[key] = value;
    }
    envRemove = [...(base.envRemove ?? [])];
  } catch {
    // 代理配置读取失败：沿用进程环境，不拦。
  }
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') merged[key] = value;
  }
  for (const [key, value] of Object.entries(proxyEnv)) {
    if (typeof value === 'string') merged[key] = value;
  }
  for (const key of envRemove) delete merged[key];
  return merged;
}

async function resolveCustomPoolAgent(opts: { cwd: string; model?: string | undefined }): Promise<Result<AcpPoolAgentSpec, BusinessError>> {
  let stored = null;
  try {
    stored = await readStoredAcpProvider();
  } catch (error) {
    return err(new BusinessError('E_PROVIDER_NOT_CONFIGURED', error instanceof Error ? error.message : String(error), 'VALIDATION'));
  }
  if (!stored) {
    return err(new BusinessError('E_PROVIDER_NOT_CONFIGURED', '未配置自定义供应商，请先在设置 → Agent 运行时 → 自定义 API 中填写', 'VALIDATION'));
  }
  const codexHome = getAcpProviderCodexHome();
  try {
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, 'config.toml'), buildCustomProviderConfigToml(stored), 'utf8');
  } catch (error) {
    return err(new BusinessError('E_PROVIDER_HOME', `自定义供应商目录初始化失败：${error instanceof Error ? error.message : String(error)}`, 'TOOL_EXECUTION'));
  }
  const local = localCodexRuntime();
  const template = DEFAULT_RUNTIME_REGISTRY.get('codex-acp')?.manifest;
  const program = local?.command ?? template?.command ?? process.execPath;
  const args = local ? [...local.args] : [...(template?.args ?? [])];
  const customEnv = buildCustomProviderSpawnEnv(stored, stored.apiKey, codexHome);
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') merged[key] = value;
  }
  for (const [key, value] of Object.entries(customEnv ?? {})) {
    if (typeof value === 'string') merged[key] = value;
  }
  return ok({
    program,
    args,
    env: merged,
    cwd: opts.cwd,
    ...(opts.model ?? stored.model ? { model: opts.model ?? stored.model } : {}),
  });
}
