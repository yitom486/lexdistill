import { DEFAULT_AGENT_RUNTIME_ID } from '../../config/agent-runtimes.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';

export function useTocModel() {
  const tocReviewRuntimeId = usePreferencesStore((s) => s.tocReviewRuntimeId);
  const setTocReviewRuntimeId = usePreferencesStore((s) => s.setTocReviewRuntimeId);
  const globalRuntimeId = usePreferencesStore((s) => s.agentRuntimeId);
  const effectiveRuntimeId = tocReviewRuntimeId || globalRuntimeId || DEFAULT_AGENT_RUNTIME_ID;
  const runtimeModels = usePreferencesStore((s) => s.runtimeModels);
  const runtimeEfforts = usePreferencesStore((s) => s.runtimeEfforts);
  const rawTocReviewModel = usePreferencesStore((s) => s.tocReviewModel);
  const setTocReviewModel = usePreferencesStore((s) => s.setTocReviewModel);
  const rawTocReviewEffort = usePreferencesStore((s) => s.tocReviewEffort);
  const setTocReviewEffort = usePreferencesStore((s) => s.setTocReviewEffort);

  // 跨运行时模型隔离：若当前运行时在 preferences 字典中有记录则以该记录为准；
  // 若无记录且当前非 codex-native，杜绝将历史残留的 codex-native 模型（如 gpt-6.1-sol）跨运行时错误下发。
  const scopedModel = runtimeModels[effectiveRuntimeId];
  const tocReviewModel = scopedModel !== undefined
    ? scopedModel
    : (effectiveRuntimeId === DEFAULT_AGENT_RUNTIME_ID ? rawTocReviewModel : '');
  const scopedEffort = runtimeEfforts[effectiveRuntimeId];
  const tocReviewEffort = scopedEffort !== undefined
    ? scopedEffort
    : (effectiveRuntimeId === DEFAULT_AGENT_RUNTIME_ID ? rawTocReviewEffort : '');
  return { effectiveRuntimeId, tocReviewModel, tocReviewEffort, setTocReviewModel, setTocReviewRuntimeId, setTocReviewEffort };
}
