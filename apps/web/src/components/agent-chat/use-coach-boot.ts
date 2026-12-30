import { useEffect } from 'react';
import { mapThreadItemsToBubbles, stripTranscriptNoise } from '../../lib/chat-transcript.js';
import { buildTutorFreeGreeting } from '../../copy/tutor-track-copy.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useAgentSessionItemsQuery } from '../../queries/useAgentQueries.js';
import { sound } from '../../utils/audio.js';
import { useCoachSession } from './coach-session.js';

/** 只在进入会话时读一次本地记录。首轮收到的 threadId 和后续缓存刷新都不能接管当前消息。 */
export function useCoachMessages(track: TrackLanguage, coachThreadId: string, scope: string = track) {
  const current = useCoachSession(track, coachThreadId, scope, coachThreadId
    ? [] : [{ id: 'open', role: 'assistant', text: buildTutorFreeGreeting(track) }]);
  const { restoreId, session } = current;
  const { setMessages } = session;
  const history = useAgentSessionItemsQuery(restoreId || null);
  useEffect(() => {
    if (!restoreId || history.isFetching || !history.isSuccess) return;
    const restored = mapThreadItemsToBubbles(history.data).map((bubble) => ({
      ...bubble,
      text: bubble.role === 'user' ? stripTranscriptNoise(bubble.text) : bubble.text,
    }));
    setMessages(restored.length ? restored : [
      { id: 'empty', role: 'system', text: '本次会话还没有可显示的消息。' },
    ]);
    session.store.setState({ restoreId: '' });
  }, [session, setMessages, restoreId, history.isFetching, history.isSuccess, history.data]);

  const clearDisplay = () => {
    sound.playClick();
    setMessages([{
      id: 'wipe',
      role: 'system',
      text: coachThreadId ? '已清屏（会话仍保留，发送消息将续写当前会话）' : '已清屏',
    }]);
  };
  return {
    ...current, setMessages, clearDisplay,
    restoring: Boolean(restoreId),
    failed: history.isError && !history.isFetching,
    retry: () => void history.refetch(),
  };
}
