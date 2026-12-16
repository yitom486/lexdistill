/**
 * Agent 运行时选项（UI 侧静态目录；id 与 @yitom/acp-client BUILTIN 运行时对齐）。
 * 后端 `GET /api/agent/runtimes` 上线后由其补充认证状态；选择只做持久化，
 * 经 agentOptions.runtimeId 下发，网关按 runtime 选适配器（Phase 1b）。
 */
export const DEFAULT_AGENT_RUNTIME_ID = 'codex-native';

export interface AgentRuntimeOption {
  id: string;
  label: string;
  hint: string;
}

export const AGENT_RUNTIME_OPTIONS: readonly AgentRuntimeOption[] = [
  { id: DEFAULT_AGENT_RUNTIME_ID, label: 'ChatGPT', hint: '使用本机 Codex CLI 和 ChatGPT 登录' },
  { id: 'claude', label: 'Claude', hint: 'Claude Code 登录或 Key' },
  { id: 'gemini', label: 'Gemini', hint: 'OAuth 或 API Key' },
  { id: 'copilot', label: 'Copilot', hint: 'GitHub 登录' },
  { id: 'opencode', label: 'OpenCode', hint: 'opencode 登录' },
  { id: 'opencode-v2', label: 'OpenCode v2', hint: 'opencode v2 登录' },
  { id: 'cursor-cli', label: 'Cursor', hint: 'Cursor 登录或 Key' },
  { id: 'deepseek', label: 'DeepSeek', hint: 'DEEPSEEK_API_KEY' },
  { id: 'antigravity', label: 'Antigravity', hint: 'Antigravity CLI (agy acp)' },
] as const;

export function normalizeAgentRuntimeId(id: string): string {
  if (id === 'codex-acp') return DEFAULT_AGENT_RUNTIME_ID;
  if (id === 'agy' || id === 'antigravity-cli') return 'antigravity';
  return id;
}

export function agentRuntimeLabel(id: string | undefined): string {
  if (!id) return 'ChatGPT';
  const normalized = normalizeAgentRuntimeId(id);
  return AGENT_RUNTIME_OPTIONS.find(option => option.id === normalized)?.label ?? 'ChatGPT';
}
