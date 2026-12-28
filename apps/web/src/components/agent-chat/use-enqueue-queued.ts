import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import { sound } from '../../utils/audio.js';
import type { ChatMessage } from './chat-shared.js';
import type { useQueueAgentMessageMutation } from '../../queries/useAgentQueries.js';

interface UseEnqueueQueuedOptions {
  input: string;
  coachThreadId: string;
  queueMessage: ReturnType<typeof useQueueAgentMessageMutation>;
  setInput: (value: string) => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
}

export function useEnqueueQueued({
  input,
  coachThreadId,
  queueMessage,
  setInput,
  setMessages,
}: UseEnqueueQueuedOptions) {
  return () => {
    const text = input.trim();
    if (!text) return;
    if (!coachThreadId) {
      toast.error('请先有一个活跃会话再加入队列');
      return;
    }
    sound.playClick();
    setInput('');
    const createdAt = Date.now();
    setMessages((prev) => [
      ...prev,
      { id: `queue_${createdAt}`, createdAt, role: 'user', text: `排队：${text}` },
    ]);
    queueMessage.mutate(
      { sessionId: coachThreadId, message: text },
      {
        onError: () => toast.error('加入队列失败'),
        onSuccess: () => toast.success('已加入下一轮队列'),
      }
    );
  };
}
