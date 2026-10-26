import type { Dispatch, SetStateAction } from 'react';
import { sound } from '../../utils/audio.js';
import { buildTutorFreeGreeting } from '../../copy/tutor-track-copy.js';
import type { ChatMessage } from './chat-shared.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';

interface UseChatThreadActionsOptions {
  busy: boolean;
  interrupt: () => void;
  track: TrackLanguage;
  coachThreadId: string;
  setCoachThreadId: (value: string) => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setHistoryOpen: (value: boolean) => void;
}

export function useChatThreadActions({
  busy,
  interrupt,
  track,
  coachThreadId,
  setCoachThreadId,
  setMessages,
  setHistoryOpen,
}: UseChatThreadActionsOptions) {
  /** 显式新建会话（清空会话，下次发送开启新会话） */
  const startNewChat = () => {
    if (busy) interrupt();
    sound.playClick();
    setCoachThreadId('');
    setMessages([
      {
        id: `open_${Date.now()}`,
        role: 'assistant',
        text: buildTutorFreeGreeting(track),
      },
    ]);
  };

  /** 仅清屏，保留 coachThreadId，便于继续恢复 */
  const clearDisplay = () => {
    sound.playClick();
    setMessages([
      {
        id: `wipe_${Date.now()}`,
        role: 'system',
        text: coachThreadId
          ? '已清屏（会话仍保留，发送消息将续写当前会话）'
          : '已清屏',
      },
    ]);
  };

  const openThread = (threadId: string) => {
    if (busy) interrupt();
    sound.playClick();
    setCoachThreadId(threadId);
    setHistoryOpen(false);
  };

  return { startNewChat, clearDisplay, openThread };
}
