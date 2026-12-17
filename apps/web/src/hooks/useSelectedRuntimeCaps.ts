import { DEFAULT_AGENT_RUNTIME_ID } from '../config/agent-runtimes.js';
import { useAgentRuntimesQuery } from '../queries/useAgentQueries.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';

/**
 * 当前选中运行时的能力开关（禁止按 id 硬编码特例）。
 * 后端未返回或查询未就绪时按可用处理（fail-open）。
 */
export function useSelectedRuntimeCaps(runtimeId?: string): {
  supportsHistory: boolean; supportsSessionTools: boolean; configured: boolean | null;
} {
  const agentRuntimeId = usePreferencesStore(state => state.agentRuntimeId);
  const targetId = runtimeId || agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID;
  const { data: statuses = [], isError } = useAgentRuntimesQuery(true);
  const selected = statuses.find(entry => entry.id === targetId);
  const caps = selected?.capabilities;
  return {
    configured: !isError && typeof selected?.configured === 'boolean' ? selected.configured : null,
    supportsHistory: caps?.supportsHistory ?? true,
    supportsSessionTools: caps?.supportsSessionTools ?? true,
  };
}
