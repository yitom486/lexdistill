import { DEFAULT_AGENT_RUNTIME_ID } from '../config/agent-runtimes.js';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/shallow';
import { useAgentGateway } from '../hooks/useAgentGateway.js';
import { useSelectedRuntimeCaps } from '../hooks/useSelectedRuntimeCaps.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { usePreferencesStore, coachScopeOf, type CoachScope } from '../stores/usePreferencesStore.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import {
  useArchiveAgentSessionMutation,
  useAgentQueueQuery,
  useAgentStatusQuery,
  useAgentSessionsQuery,
  useAgentRealtimeInvalidation,
  useDeleteAgentQueueItemMutation,
  useQueueAgentMessageMutation,
} from '../queries/useAgentQueries.js';
import { useQueryClient } from '@tanstack/react-query';
import { ChatPanelHeader } from './agent-chat/ChatPanelHeader.js';
import { ChatMessageList } from './agent-chat/ChatMessageList.js';
import { ReadingQuote } from './agent-chat/ReadingQuote.js';
import { ChatComposer } from './agent-chat/ChatComposer.js';
import { useChatTurn } from './agent-chat/use-chat-turn.js';
import { useCoachMessages } from './agent-chat/use-coach-boot.js';
import { useChatDismiss } from './agent-chat/use-chat-dismiss.js';
import { useEnqueueQueued } from './agent-chat/use-enqueue-queued.js';
import { Button } from './ui/button.js';
import { sound } from '../utils/audio.js';
import { buildCoachClientSnapshot } from './agent-chat/coachSnapshot.js';
import { useReadingFocusStore } from '../stores/useReadingFocusStore.js';
import { forgetCoachSession } from './agent-chat/coach-session.js';

interface AgentChatPanelProps {
  visible?: boolean;
  className?: string;
  onClose?: () => void;
}

/**
 * 对齐 Inkdown / Agent VS Code 风格：顶栏状态 + 底栏 mode/model/thinking + 流式气泡。
 * 仅经 Gateway；不引入厂商 SDK。
 */
export function AgentChatPanel(props: AgentChatPanelProps) {
  const profile = useUserProfileStore((s) => s.profile);
  const track = normalizeTrackLanguage(profile.targetLanguage);
  const scope = usePreferencesStore(useShallow((s) => coachScopeOf(s, track)));
  const setScope = usePreferencesStore((s) => s.setCoachScope);
  const ensureScope = usePreferencesStore((s) => s.ensureCoachScope);
  const globalRuntimeId = usePreferencesStore((s) => s.agentRuntimeId);
  const runtimeId = scope.runtimeId || globalRuntimeId || DEFAULT_AGENT_RUNTIME_ID;
  useEffect(() => { ensureScope(track); }, [track, ensureScope]);

  // 仅主动切换才重建面板。收完首轮才获得会话 ID，此时必须保留当前气泡。
  const [selection, setSelection] = useState(0);
  const client = useQueryClient();
  const openThread = (threadId: string) => {
    sound.playClick();
    forgetCoachSession(client, track);
    setScope(track, { threadId });
    setSelection((value) => value + 1);
  };
  const scopeKey = JSON.stringify([profile.userId, track, runtimeId, selection]);
  return (
    <CoachConversation key={scopeKey} {...props} scopeKey={scopeKey} track={track}
      scope={scope} effectiveRuntimeId={runtimeId} openThread={openThread} />
  );
}

interface ConversationProps extends AgentChatPanelProps {
  scopeKey: string;
  track: TrackLanguage;
  scope: CoachScope;
  effectiveRuntimeId: string;
  openThread: (threadId: string) => void;
}

function CoachConversation({
  className = '', onClose, visible = true, scopeKey, track, scope, effectiveRuntimeId, openThread,
}: ConversationProps) {
  const gateway = useAgentGateway();
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const activeTab = useStudySessionStore((s) => s.activeTab);
  const setScope = usePreferencesStore((s) => s.setCoachScope);
  const startNewChat = () => openThread('');
  const userId = useUserProfileStore((s) => s.profile.userId);
  const { session, messages, setMessages, busy, health: agentTurnHealth, isSelected,
    clearDisplay, restoring, failed, retry } = useCoachMessages(
      track, scope.threadId, JSON.stringify([userId, effectiveRuntimeId]),
    );
  const { lastCoachPromptRef } = session;

  const { threadId: coachThreadId, modelId: coachModelId, effort: coachEffort } = scope;
  const { approvalPolicy: coachApprovalPolicy, persistThread: coachPersistThread } = scope;
  const setCoachModelId = (v: string) => setScope(track, { modelId: v });
  const setCoachEffort = (v: string) => setScope(track, { effort: v });
  const setCoachApprovalPolicy = (v: string) => setScope(track, { approvalPolicy: v });
  const ownsSession = () => {
    const prefs = usePreferencesStore.getState();
    const selected = coachScopeOf(prefs, track);
    return isSelected() && useUserProfileStore.getState().profile.userId === userId &&
      (selected.runtimeId || prefs.agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID) === effectiveRuntimeId;
  };
  const setCoachThreadId = (threadId: string) => {
    if (!ownsSession()) return;
    session.threadId = threadId;
    setScope(track, { threadId });
  };
  const setCoachPersistThread = (v: boolean) => setScope(track, { persistThread: v });
  const setScopedRuntimeId = (v: string) => setScope(track, { runtimeId: v });
  const queryClient = useQueryClient();

  // 面板可见时轮询运行时就绪状态：空闲期运行时掉线，界面要能自己变
  const { data: agentStatus, refetch: refetchAgentStatus } = useAgentStatusQuery({
    refetchInterval: visible ? 15_000 : false,
  });
  // 次级探测门控：等 status 确认已联动再发。避免未联动/启动期 6 路打空，
  // 与后端 ensureConnection single-flight 形成双保险（启动期只 spawn 一次）。
  const agentQueriesReady =
    Boolean(gateway.isConnected) && agentStatus?.available === true;
  const runtimeCaps = useSelectedRuntimeCaps(effectiveRuntimeId);
  const { data: sessionsData, refetch: refetchThreads } = useAgentSessionsQuery(
    agentQueriesReady && runtimeCaps.supportsHistory
  );
  const sessions = sessionsData?.sessions ?? [];
  const archiveThread = useArchiveAgentSessionMutation();
  useAgentRealtimeInvalidation();
  const queueMessage = useQueueAgentMessageMutation();
  const deleteQueueItem = useDeleteAgentQueueItemMutation();
  const { data: queueItems = [] } = useAgentQueueQuery(
    coachThreadId || null,
    Boolean(coachThreadId) && agentQueriesReady && runtimeCaps.supportsHistory
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [composerSettingsOpen, setComposerSettingsOpen] = useState(false);
  const dismiss = useChatDismiss(visible, onClose, setHistoryOpen, setComposerSettingsOpen);

  // P3-3：标量订阅（稳定引用，防重渲染循环）；仅阅读页 store 非空才附 focus。
  const readingDocumentId = useReadingFocusStore((s) => s.documentId);
  const readingSurface = useReadingFocusStore((s) => s.surface);
  const snapshot = useCallback(() => {
    return buildCoachClientSnapshot({
      track,
      activeTab,
      readingDocumentId,
      readingSurface,
    });
  }, [track, activeTab, readingDocumentId, readingSurface]);

  const enqueueQueued = useEnqueueQueued({
    input,
    coachThreadId,
    queueMessage,
    setInput,
    setMessages,
  });

  const {
    startQueuedTurn,
    usagePercent,
    send,
    retryLastAgentTurn,
    respondApproval,
    interrupt,
  } = useChatTurn({
    gateway, runtimeId: effectiveRuntimeId, session,
    canStartQueued: () => ownsSession() &&
      normalizeTrackLanguage(useUserProfileStore.getState().profile.targetLanguage) === track,
    snapshot,
    track,
    setInput,
    coachModelId,
    coachEffort,
    coachApprovalPolicy,
    coachThreadId,
    coachPersistThread,
    setCoachThreadId,
    queryClient,
    refetchAgentStatus,
  });
  const connected = gateway.isConnected;
  const agentAvailable = agentStatus?.available === true;

  const composerSettingsNonDefault = Boolean(
    (coachApprovalPolicy && coachApprovalPolicy !== 'never') ||
      (coachEffort && coachEffort !== 'medium')
  );

  return (
    <div
      onKeyDown={dismiss.onKeyDown}
      className={`flex h-full min-h-0 flex-col overflow-hidden bg-surface text-ink ${className}`}
    >
        <ChatPanelHeader
          connected={connected}
          agentAvailable={agentAvailable}
          usagePercent={usagePercent}
          agentTurnHealth={agentTurnHealth}
          lastCoachPrompt={lastCoachPromptRef.current}
          busy={busy}
          retryLastAgentTurn={retryLastAgentTurn}
          runtimeId={effectiveRuntimeId}
          onRuntimeSelect={setScopedRuntimeId}
          onRuntimeChange={() => startNewChat()}
          track={track}
          coachThreadId={coachThreadId}
          historyOpen={historyOpen}
          setHistoryOpen={setHistoryOpen}
          refetchThreads={() => void refetchThreads()}
          sessions={sessions}
          startNewChat={startNewChat}
          openSession={openThread}
          coachPersistThread={coachPersistThread}
          setCoachPersistThread={setCoachPersistThread}
          archiveThread={archiveThread}
          clearDisplay={restoring || busy ? undefined : clearDisplay}
          onClose={onClose ? dismiss.close : undefined}
        />

        {restoring ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-sm text-ink-muted">
            {failed ? (
              <div role="alert" className="flex flex-col items-center gap-3">
                无法读取这次会话，原记录未被改写。
                <Button type="button" variant="outline" onClick={retry}>重新读取</Button>
              </div>
            ) : <p role="status">正在恢复上次会话…</p>}
          </div>
        ) : <>
          <ChatMessageList
            queueItems={queueItems}
            busy={busy}
            startQueuedTurn={startQueuedTurn}
            coachThreadId={coachThreadId}
            deleteQueueItem={deleteQueueItem}
            messages={messages}
            respondApproval={respondApproval}
            endRef={endRef}
            coachEffort={coachEffort}
            track={track}
          />

          {visible && activeTab === 'READING' && <ReadingQuote setInput={setInput} />}
          <ChatComposer
            input={input}
            setInput={setInput}
            send={send}
            voiceScope={visible && connected ? JSON.stringify([scopeKey, coachThreadId, gateway.sessionId]) : undefined}
            busy={busy}
            runtimeId={effectiveRuntimeId}
            composerSettingsOpen={composerSettingsOpen}
            setComposerSettingsOpen={setComposerSettingsOpen}
            composerSettingsNonDefault={composerSettingsNonDefault}
            coachApprovalPolicy={coachApprovalPolicy}
            setCoachApprovalPolicy={setCoachApprovalPolicy}
            coachEffort={coachEffort}
            setCoachEffort={setCoachEffort}
            coachModelId={coachModelId}
            setCoachModelId={setCoachModelId}
            enqueueQueued={enqueueQueued}
            interrupt={interrupt}
            queueMessage={queueMessage}
            coachThreadId={coachThreadId}
            agentStatus={agentStatus}
          />
        </>}
      </div>
  );
}
