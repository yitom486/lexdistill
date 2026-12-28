import { ChatHistoryMenu } from '@yitom/chat-ui';
import { sound } from '../../utils/audio.js';
import type { AgentSessionDto } from '../../queries/useAgentQueries.js';

interface ChatHistoryPopoverProps {
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  refetchThreads: () => void;
  sessions: AgentSessionDto[];
  coachThreadId: string;
  startNewChat: () => void;
  openSession: (sessionId: string) => void;
  coachPersistThread: boolean;
  setCoachPersistThread: (v: boolean) => void;
  archiveThread: {
    mutate: (id: string, opts?: { onSuccess?: () => void }) => void;
  };
}

/**
 * 会话历史：列表与弹层形态由 `@yitom/chat-ui` 的 `ChatHistoryMenu` 提供，
 * 这里只接业务——归档的调用、提示音，以及「保留新会话」开关。
 */
export function ChatHistoryPopover(props: ChatHistoryPopoverProps) {
  const {
    historyOpen,
    setHistoryOpen,
    refetchThreads,
    sessions,
    coachThreadId,
    startNewChat,
    openSession,
    coachPersistThread,
    setCoachPersistThread,
    archiveThread,
  } = props;

  return (
    <ChatHistoryMenu
      open={historyOpen}
      onOpenChange={setHistoryOpen}
      entries={sessions.map((t) => ({
        id: t.id,
        title: t.name || t.preview || t.id.slice(0, 12),
        // 桌面会话保存 Unix 毫秒，ChatHistoryMenu 接收 Unix 秒。
        ...(t.updatedAt ? { timestamp: Math.floor(t.updatedAt / 1000) } : { subtitle: t.id.slice(0, 8) }),
      }))}
      activeId={coachThreadId}
      onRefresh={() => {
        sound.playClick();
        void refetchThreads();
      }}
      onSelect={openSession}
      onCreate={() => {
        startNewChat();
        setHistoryOpen(false);
      }}
      onArchive={(id) => {
        sound.playClick();
        archiveThread.mutate(id, {
          onSuccess: () => {
            if (coachThreadId === id) startNewChat();
          },
        });
      }}
      footer={
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={coachPersistThread}
            onChange={(e) => setCoachPersistThread(e.target.checked)}
          />
          保留新会话（关闭后可恢复）
        </label>
      }
    />
  );
}
