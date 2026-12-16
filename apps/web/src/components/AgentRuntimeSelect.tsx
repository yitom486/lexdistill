import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useAgentContextUsageStore } from '../stores/useAgentContextUsageStore.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { DEFAULT_AGENT_RUNTIME_ID, AGENT_RUNTIME_OPTIONS, agentRuntimeLabel, normalizeAgentRuntimeId } from '../config/agent-runtimes.js';
import { useAgentRuntimesQuery } from '../queries/useAgentQueries.js';
import { chatMenuItem, compactSelect } from './agent-chat/chat-shared.js';

export interface AgentRuntimeSelectProps {
  value?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  disabled?: boolean | undefined;
  onCustomApi?: (() => void) | undefined;
  /** 运行时真正切换时触发（custom 入口不触发）：调用方据此重置会话。 */
  onRuntimeChange?: ((previous: string, next: string) => void) | undefined;
  triggerClassName?: string | undefined;
}

/**
 * Agent 运行时下拉（支持受控模式或自读写偏好）：ChatGPT 默认；自定义 API 默认进设置页（可被覆盖）。
 * 模型 id 不跨运行时通用：切换时存档当前选择并恢复目标槽位（空=运行时默认），互不串味。
 */
export function AgentRuntimeSelect({
  value: controlledValue,
  onValueChange: controlledOnChange,
  disabled,
  onCustomApi,
  onRuntimeChange,
  triggerClassName,
}: AgentRuntimeSelectProps) {
  const agentRuntimeId = usePreferencesStore(state => state.agentRuntimeId);
  const setAgentRuntimeId = usePreferencesStore(state => state.setAgentRuntimeId);
  const setActiveTab = useStudySessionStore(state => state.setActiveTab);
  const { data: statuses = [] } = useAgentRuntimesQuery(true);
  const statusOf = (id: string) => statuses.find(entry => entry.id === id)?.configured ?? null;
  const goCustomApi = onCustomApi ?? (() => setActiveTab('SETTINGS'));

  const currentRuntimeId = normalizeAgentRuntimeId(
    controlledValue !== undefined ? (controlledValue || DEFAULT_AGENT_RUNTIME_ID) : (agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID)
  );

  // 选项以后端目录为准（源头是 acp-client 内置模板；加新 Agent 只改 acp-client 即同步）；
  // 后端不可达时回退静态表，保证离线可渲染。
  const options = statuses.length > 0
    ? statuses.map(entry => ({ id: entry.id, label: entry.label, hint: entry.hint }))
    : AGENT_RUNTIME_OPTIONS.map(option => ({ ...option }));

  const switchRuntime = (value: string) => {
    const prev = currentRuntimeId;
    if (!value || value === prev) return;
    if (controlledOnChange) {
      controlledOnChange(value);
      onRuntimeChange?.(prev, value);
      return;
    }
    const state = usePreferencesStore.getState();
    state.setRuntimeModel(prev, state.coachModelId);
    state.setRuntimeEffort(prev, state.coachEffort);
    state.setCoachModelId(state.runtimeModels[value] ?? '');
    state.setCoachEffort(state.runtimeEfforts[value] ?? '');
    // 上下文用量是按会话的：切运行时即失效，不拿别家的数字充数。
    useAgentContextUsageStore.getState().setUsage(null);
    setAgentRuntimeId(value);
    onRuntimeChange?.(prev, value);
  };

  return (
    <Select
      value={currentRuntimeId}
      onValueChange={(value) => {
        if (value === '__custom__') {
          goCustomApi();
          return;
        }
        if (value) switchRuntime(String(value));
      }}
      {...(disabled ? { disabled: true as const } : {})}
    >
      <SelectTrigger className={triggerClassName || `${compactSelect} max-w-[10rem]`} aria-label="选择 Agent 运行时">
        <SelectValue>{agentRuntimeLabel(currentRuntimeId)}</SelectValue>
      </SelectTrigger>
      <SelectContent className="border-line bg-paper-soft text-ink">
        <div className="px-2 py-1 text-[10px] text-ink-ghost">切换 Agent 运行时</div>
        {options.map(option => {
          const configured = statusOf(option.id);
          return (
            <SelectItem key={option.id} value={option.id} className={chatMenuItem}>
              {option.label}{configured === false ? '（未配置）' : ''}
            </SelectItem>
          );
        })}
        <div className="px-2 py-1 text-[10px] text-ink-ghost">认证 / 供应商</div>
        <SelectItem value="__custom__" className={chatMenuItem}>
          自定义 API…
        </SelectItem>
      </SelectContent>
    </Select>
  );
}
