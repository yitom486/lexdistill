import { discoverThinking, resolveThinkingModelId } from '../../runtime/router/model-thinking.js';
import { findModelConfigOption, parseAcpConfigOptions, AcpClient, DEFAULT_RUNTIME_REGISTRY, type AcpClientCallbacks } from '@yitom/acp-client';
import { BusinessError } from '@lexdistill/shared';
import { buildCustomProviderSpawnEnv, getAcpProviderCodexHome, provisionCustomProviderCodexHome, readStoredAcpProvider } from '@yitom/acp-client/internal';
import { DEFAULT_RUNTIME_ID, PROVIDER_PROTOCOL_ERROR, resolveAgentRuntimeId, toUpstreamAcpRuntimeId } from '../../runtime/router/runtime-catalog.js';

/** One SDK entry for conversation, model discovery and textbook workers. */
export async function createRuntimeClient(
  runtimeId: string, workspaceRoot: string, callbacks: AcpClientCallbacks = {},
): Promise<AcpClient> {
  const id = resolveAgentRuntimeId(runtimeId);
  const upstream = id === 'custom' ? DEFAULT_RUNTIME_ID : toUpstreamAcpRuntimeId(id);
  const plugin = DEFAULT_RUNTIME_REGISTRY.get(upstream);
  if (!plugin) throw new BusinessError('E_ACP_RUNTIME_UNKNOWN', 'ACP 运行时未注册。', 'VALIDATION');

  let env: Record<string, string | undefined> | undefined;
  if (id === 'custom') {
    const provider = await readStoredAcpProvider();
    if (provider && provider.wireApi !== 'responses') {
      throw new BusinessError('E_PROVIDER_PROTOCOL', PROVIDER_PROTOCOL_ERROR, 'VALIDATION');
    }
    const home = getAcpProviderCodexHome();
    if (!provider || !await provisionCustomProviderCodexHome(provider, home)) {
      throw new BusinessError('E_PROVIDER_NOT_CONFIGURED', '自定义供应商未配置或初始化失败，请检查设置。', 'VALIDATION');
    }
    env = buildCustomProviderSpawnEnv(provider, provider.apiKey, home);
  }

  return new AcpClient({
    runtime: plugin, workspaceRoot, callbacks, ...(env ? { env } : {}),
    clientInfo: { name: 'lexdistill-gateway', version: '1.0.0' },
    hostCapabilities: { readTextFile: false, writeTextFile: false, terminal: false },
    terminalEnv: { policy: 'minimal' },
    promptIdleTimeoutMs: 180_000,
    promptMaxDurationMs: 540_000,
  });
}

export const sessionConfig = {
  describeConfigIds(options: unknown) {
    const parsed = parseAcpConfigOptions(options);
    const model = findModelConfigOption(parsed);
    return { model: model?.configId ?? null, effort: discoverThinking(parsed, model).effortConfigId };
  },
  resolveThinkingModelId(options: unknown, effort: string, modelHint?: string) {
    const model = findModelConfigOption(parseAcpConfigOptions(options));
    return model ? resolveThinkingModelId(model, effort, modelHint) : null;
  },
};
