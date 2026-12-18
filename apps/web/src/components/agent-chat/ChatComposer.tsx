import React from 'react';
import { CoachVoiceInput } from './CoachVoiceInput.js';
import { agentRuntimeLabel } from '../../config/agent-runtimes.js';
import { audioBlockReason, type VoiceClip } from '@lexdistill/shared';
import { ListOrdered } from 'lucide-react';
import { ChatComposer as ChatComposerShell } from '@yitom/chat-ui';
import { Button } from '../ui/button.js';
import { useSelectedRuntimeCaps } from '../../hooks/useSelectedRuntimeCaps.js';
import { useAgentRuntimeOptionsQuery } from '../../queries/useAgentQueries.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select.js';
import type { AgentStatusDto } from '../../queries/useAgentQueries.js';
import { chatMenuItem, compactSelect } from './chat-shared.js';
import { ComposerSettingsPopover } from './ComposerSettingsPopover.js';

export interface ChatComposerProps {
  input: string;
  setInput: (v: string) => void;
  send: (raw: string, audio?: VoiceClip) => void;
  voiceScope?: string | undefined;
  busy: boolean;
  composerSettingsOpen: boolean;
  setComposerSettingsOpen: (open: boolean) => void;
  composerSettingsNonDefault: boolean;
  coachApprovalPolicy: string;
  setCoachApprovalPolicy: (v: string) => void;
  coachEffort: string;
  setCoachEffort: (v: string) => void;
  coachModelId: string;
  setCoachModelId: (v: string) => void;
  enqueueQueued: () => void;
  interrupt: () => void;
  queueMessage: { isPending: boolean };
  coachThreadId: string;
  /** 当前语言作用域下的运行时：模型与能力都按它探测 */
  runtimeId: string;
  agentStatus?: AgentStatusDto | undefined;
}

/**
 * 输入区宿主薄适配：形态、键盘语义、发送/停止由 `@yitom/chat-ui` 的 `ChatComposer` 提供。
 * 这里只接业务——会话参数、运行时与模型选择、加入下一轮队列、底部能力提示。
 */
export function ChatComposer(props: ChatComposerProps) {
  const {
    input,
    setInput,
    send,
    busy,
    composerSettingsOpen,
    setComposerSettingsOpen,
    composerSettingsNonDefault,
    coachApprovalPolicy,
    setCoachApprovalPolicy,
    coachEffort,
    setCoachEffort,
    coachModelId,
    setCoachModelId,
    enqueueQueued,
    interrupt,
    queueMessage,
    coachThreadId,
    runtimeId,
    agentStatus,
  } = props;

  const runtimeCaps = useSelectedRuntimeCaps(runtimeId);
  const runtimeOptions = useAgentRuntimeOptionsQuery(
    runtimeId,
    Boolean(runtimeId),
    coachModelId || undefined
  );

  const modelChoices = runtimeOptions.data?.models ?? [];
  const selected = modelChoices.find((m) => m.value === coachModelId);
  const modelValue = coachModelId || '__auto__';
  const resolvedModelLabel = coachModelId ? selected?.label ?? `${coachModelId}（待确认）` : '运行时默认';
  const probeError = runtimeOptions.data?.error;
  const blocked = audioBlockReason(runtimeOptions.isFetching || runtimeOptions.isError || probeError || (coachModelId && !selected)
    ? 'unknown' : runtimeOptions.data?.audioPromptSupport);
  const effortChoices = runtimeOptions.data?.efforts ?? [];

  const configurationHint = runtimeCaps.configured === false
    ? '请在设置中检查所选助手的安装和登录。'
    : runtimeOptions.isError || probeError || (coachModelId && !selected && !runtimeOptions.isFetching)
      ? '暂时无法确认所选模型，请检查设置。'
      : null;
  const hint = configurationHint || (agentStatus && !agentStatus.available
    ? '本机服务尚未就绪。'
    : runtimeCaps.supportsHistory ? '本机历史 · 排队需连接' : '当前助手不支持历史和排队');

  return (
    <footer className="shrink-0 p-3 pt-1.5">
      {props.voiceScope && !busy && !configurationHint && (blocked
        ? <p className="mb-2 text-xs text-ink-muted">{blocked}</p>
        : <CoachVoiceInput key={JSON.stringify([props.voiceScope, runtimeId, coachModelId, coachEffort])}
            destination={agentRuntimeLabel(runtimeId) + ' · ' + resolvedModelLabel}
            onSend={clip => send(input, clip)} />)}
      <ChatComposerShell
        value={input}
        onValueChange={setInput}
        onSubmit={(val) => {
          const text = val.trim();
          if (!text) return false;
          void send(text);
          return true;
        }}
        running={busy}
        onStop={interrupt}
        aria-label="向导师发消息"
        hint={hint + ' · /agent 查看会话操作'}
        toolbarStart={
          <>
            <ComposerSettingsPopover
              open={composerSettingsOpen}
              onOpenChange={setComposerSettingsOpen}
              nonDefault={composerSettingsNonDefault}
              approvalPolicy={coachApprovalPolicy}
              onApprovalPolicyChange={setCoachApprovalPolicy}
              effort={coachEffort}
              onEffortChange={setCoachEffort}
              effortChoices={effortChoices}
              disabled={busy}
            />

            <div className="min-w-0 max-w-[14rem] flex-1">
              <Select
                value={modelValue}
                onValueChange={(v) => setCoachModelId(v === '__auto__' ? '' : String(v ?? ''))}
                disabled={busy || modelChoices.length === 0}
              >
                <SelectTrigger
                  className={`${compactSelect} whitespace-nowrap`}
                  title={probeError || resolvedModelLabel}
                  aria-label="选择模型"
                >
                  <SelectValue placeholder="Model">
                    <span className="block min-w-0 truncate">{resolvedModelLabel}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent className="border-line bg-paper-soft text-ink">
                  <SelectItem value="__auto__" className={chatMenuItem}>
                    运行时默认
                  </SelectItem>
                  {coachModelId && !selected && (
                    <SelectItem value={coachModelId} disabled className={chatMenuItem}>{resolvedModelLabel}</SelectItem>
                  )}
                  {modelChoices.map((m) => (
                    <SelectItem key={m.value} value={m.value} className={chatMenuItem}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        }
        renderActions={() =>
          busy ? (
            <Button
              type="button"
              size="icon"
              className="size-8 shrink-0 rounded-full border border-line"
              variant="outline"
              title="加入下一轮队列"
              aria-label="加入下一轮队列"
              disabled={!input.trim() || !coachThreadId || queueMessage.isPending}
              onClick={enqueueQueued}
            >
              <ListOrdered className="size-4" />
            </Button>
          ) : null
        }
      />
    </footer>
  );
}
