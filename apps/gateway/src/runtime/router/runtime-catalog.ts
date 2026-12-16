import { BUILTIN_ACP_RUNTIMES, DEFAULT_RUNTIME_REGISTRY, type AcpRuntimeSupportTier } from '@yitom/acp-client';
import { BusinessError } from '@lexdistill/shared';
import { getAcpProviderStatus } from '@yitom/acp-client/internal';

export const PROVIDER_PROTOCOL_ERROR = '原生运行时需要 Responses API。请确认自定义端点支持该协议后重新保存。';
export const DEFAULT_RUNTIME_ID = 'codex-native';
export const ANTIGRAVITY_RUNTIME_ID = 'antigravity';
const UPSTREAM_ANTIGRAVITY_RUNTIME_ID = 'antigravity-cli';
const LEGACY_AGY_RUNTIME_ID = 'agy';

/**
 * 旧版 ChatGPT 入口迁到原生插件，Antigravity 的两个别名统一为产品 ID。
 */
export function normalizeAgentRuntimeId(runtimeId: string): string {
  if (runtimeId === 'codex-acp') return DEFAULT_RUNTIME_ID;
  if (runtimeId === LEGACY_AGY_RUNTIME_ID || runtimeId === UPSTREAM_ANTIGRAVITY_RUNTIME_ID) {
    return ANTIGRAVITY_RUNTIME_ID;
  }
  return runtimeId;
}

/** 将 LexDistill 对外运行时 id 翻译为 @yitom/acp-client 上游内置 id。 */
export function toUpstreamAcpRuntimeId(runtimeId: string): string {
  const normalized = normalizeAgentRuntimeId(runtimeId);
  if (normalized === ANTIGRAVITY_RUNTIME_ID) return UPSTREAM_ANTIGRAVITY_RUNTIME_ID;
  return normalized;
}

/**
 * Agent 运行时目录（网关侧唯一 owner：可用性事实）。
 * id 与前端 `apps/web/src/config/agent-runtimes.ts` 对齐（codex-native 默认）；
 * 展示文案直接取 acp-client 内置模板，不另起一份映射。
 */
export interface AgentRuntimeStatus {
  id: string;
  label: string;
  hint: string;
  /** true=可连；false=缺凭证；null=无法判定（前端显示未验证）。 */
  configured: boolean | null;
  supportTier?: AcpRuntimeSupportTier | undefined;
  verifiedVersions?: readonly string[] | undefined;
  capabilities: AgentRuntimeCapabilities;
}

/**
 * 按运行时能力开关（单一事实源，前端据此展示能力状态，禁止按 id 硬编码特例）。
 * 模型/思考深度一律走 ACP 探针（与 setConfigOption 同一口径）；历史/队列走网关台账。
 */
export interface AgentRuntimeCapabilities {
  /**
   * 网关台账历史/队列可用（sessions/items/改名/归档/队列按归属路由）。
   * ACP 运行时全开（台账以 ACP 会话 id 为键）。
   */
  supportsHistory: boolean;
  /**
   * 会话 MCP 工具实测可用（模型能经 MCP 调回网关桥工具并完成多轮调用）。
   * 固定工具任务（vocabulary.explain）的唯一门禁，见下方 SESSION_TOOLS_VERIFIED。
   */
  supportsSessionTools: boolean;
}

const AGENT_DEFAULT_CAPABILITIES: AgentRuntimeCapabilities = {
  supportsHistory: true,
  // 未验证：antigravity (agy acp 1.5.21) 实测未能回调网关 HTTP SessionToolBridge，先按不支持处理。
  supportsSessionTools: false,
};

/**
 * 会话 MCP 工具实测通过的运行时（网关唯一口径；固定工具任务门禁的事实源）：
 * - codex-native：gpt-6-luna 实测两步工具调用、严格恢复后换端点写入及教材提交；
 * - opencode：单工具＋先读后写两轮 MCP 调用实测通过；
 * - antigravity（agy acp 1.5.21）：实测连接模型与普通问答正常，但未能经 HTTP MCP 桥回调网关工具，暂不放行；
 * - 其余（含 custom）：未验证，按不支持处理（fail-fast 明示，不烧模型轮次）。
 */
const SESSION_TOOLS_VERIFIED: ReadonlySet<string> = new Set([DEFAULT_RUNTIME_ID, 'opencode']);

function capabilitiesFor(runtimeId: string): AgentRuntimeCapabilities {
  return { ...AGENT_DEFAULT_CAPABILITIES, supportsSessionTools: SESSION_TOOLS_VERIFIED.has(runtimeId) };
}

function isCliCommandAvailable(upstreamRuntimeId: string): boolean | null {
  try {
    const resolved = DEFAULT_RUNTIME_REGISTRY.get(upstreamRuntimeId)?.spawn?.resolveCommand?.();
    if (resolved === undefined) return null;
    return resolved !== null;
  } catch {
    return null;
  }
}

function envConfigured(requiredEnvKeys: readonly string[] | undefined): boolean | null {
  if (!requiredEnvKeys || requiredEnvKeys.length === 0) return null;
  return requiredEnvKeys.some(key => Boolean(process.env[key]?.trim()));
}

// ChatGPT uses the SDK native transport. Other vendors retain their existing ACP plugins.
const runtimes = BUILTIN_ACP_RUNTIMES.filter(entry =>
  entry.id === DEFAULT_RUNTIME_ID || (entry.id !== 'codex-acp' && entry.id !== LEGACY_AGY_RUNTIME_ID
    && !DEFAULT_RUNTIME_REGISTRY.get(entry.id)?.transport));

export function listAgentRuntimes(): AgentRuntimeStatus[] {
  return runtimes
    .map(entry => {
      const id = normalizeAgentRuntimeId(entry.id);
      const label = id === DEFAULT_RUNTIME_ID ? 'ChatGPT' : id === ANTIGRAVITY_RUNTIME_ID ? 'Antigravity' : entry.name;
      let configured = envConfigured(entry.requiredEnvKeys);
      if (id === DEFAULT_RUNTIME_ID) {
        configured = isCliCommandAvailable(entry.id) === false
          ? false
          : DEFAULT_RUNTIME_REGISTRY.get(entry.id)?.auth?.probeAuth?.().looksLoggedIn ?? null;
      } else if (id === ANTIGRAVITY_RUNTIME_ID) {
        configured = isCliCommandAvailable(entry.id);
      }
      return {
        id,
        label,
        hint: entry.authHint || entry.description,
        configured,
        ...(entry.supportTier ? { supportTier: entry.supportTier } : {}),
        ...(entry.verifiedVersions?.length ? { verifiedVersions: [...entry.verifiedVersions] } : {}),
        capabilities: capabilitiesFor(id),
      };
    });
}

/** 自定义供应商伪条目（id 固定 'custom'，与前端 __custom__ 入口对应）。 */
export async function customRuntimeStatus(): Promise<AgentRuntimeStatus> {
  const status = await getAcpProviderStatus();
  const compatible = status.configured && status.wireApi === 'responses';
  return {
    id: 'custom',
    label: '自定义 API',
    hint: status.configured && !compatible ? PROVIDER_PROTOCOL_ERROR : status.configured ? `${status.name || '已配置'} · ${status.model || ''}`.trim() : '自备兼容端点（OpenAI 兼容）',
    configured: compatible,
    capabilities: AGENT_DEFAULT_CAPABILITIES,
  };
}

/**
 * 固定工具任务的运行时门禁（网关唯一口径，供 turn-handlers 在建会话前 fail-fast）。
 * 未验证的运行时不建会话、不烧模型轮次；调用方负责把 false 翻译为可读指引。
 */
export function runtimeSupportsSessionTools(runtimeId?: string | undefined): boolean {
  if (!runtimeId) return false;
  return capabilitiesFor(normalizeAgentRuntimeId(runtimeId)).supportsSessionTools;
}

export function resolveAgentRuntimeId(runtimeId?: string | undefined): string {
  const id = runtimeId?.trim() || DEFAULT_RUNTIME_ID;
  if (id === 'custom') return id;
  const upstreamId = toUpstreamAcpRuntimeId(id);
  if (!runtimes.some(entry => entry.id === upstreamId)) {
    throw new BusinessError('E_ACP_RUNTIME_UNKNOWN', '所选 ACP 运行时未注册，请重新选择。', 'VALIDATION');
  }
  return normalizeAgentRuntimeId(id);
}
