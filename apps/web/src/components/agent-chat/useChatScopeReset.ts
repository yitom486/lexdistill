import { useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { buildTutorFreeGreeting } from '../../copy/tutor-track-copy.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import type { ChatMessage, AgentTurnHealth } from './chat-shared.js';

interface UseChatScopeResetOptions {
  scopeKey: string;
  busy: boolean;
  interrupt: () => void;
  coachThreadId: string;
  setBusy: (value: boolean) => void;
  setInput: (value: string) => void;
  setAgentTurnHealth: (value: AgentTurnHealth) => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  track: TrackLanguage;
}

export function useChatScopeReset({
  scopeKey,
  busy,
  interrupt,
  coachThreadId,
  setBusy,
  setInput,
  setAgentTurnHealth,
  setMessages,
  track,
}: UseChatScopeResetOptions): void {
  // 语言或该语言的运行时一变 = 换一个会话域：上一域的流与消息不能带过来
  const scopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    if (scopeKeyRef.current === scopeKey) return;
    scopeKeyRef.current = scopeKey;
    if (busy) interrupt();
    setBusy(false);
    setInput('');
    setAgentTurnHealth({ state: 'idle' });
    setMessages(
      coachThreadId
        ? [{ id: 'resume', role: 'system', text: '正在恢复上次会话…' }]
        : [{ id: `open_${Date.now()}`, role: 'assistant', text: buildTutorFreeGreeting(track) }]
    );
    // 依赖只用于读取切换瞬间的值；守卫保证只在 scopeKey 真正变化时执行
  }, [scopeKey, busy, coachThreadId, interrupt, setInput, track]);
}
