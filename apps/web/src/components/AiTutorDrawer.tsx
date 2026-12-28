import type { PanelResize } from '../hooks/useAppPanelResize.js';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from './ui/button.js';
import { sound } from '../utils/audio.js';
import { useAgentGateway } from '../hooks/useAgentGateway.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import type { ContextSnapshot } from '@lexdistill/agent-runtime';
import {
  buildTutorBootstrapPrompt,
  buildTutorOfflineReply,
  buildTutorOpeningGreeting,
  getTutorTrackCopy,
} from '../copy/tutor-track-copy.js';

import type { AiTutorContext } from '../stores/tutor-context.js';

export type { AiTutorContext };

import { useTutorStream } from './ai-tutor/useTutorStream.js';
import { useTutorPanelFocus } from './ai-tutor/useTutorPanelFocus.js';
import { normalizeTutorLanguage, buildTutorClientSnapshot } from './ai-tutor/tutorSnapshot.js';
import { buildQuizMePrompt, buildExpandAskPrompt } from './ai-tutor/tutorQuickPrompts.js';
import { TutorDrawerHeader } from './ai-tutor/TutorDrawerHeader.js';
import { TutorMessageList } from './ai-tutor/TutorMessageList.js';
import { TutorComposer } from './ai-tutor/TutorComposer.js';

interface AiTutorDrawerProps {
  isOpen: boolean;
  /** false 时不渲染；true 时即使关闭也 keep-alive */
  mounted?: boolean;
  onClose: () => void;
  context: AiTutorContext | null;
  resize?: PanelResize;
}

export function AiTutorDrawer({
  isOpen,
  mounted = true,
  onClose,
  context,
  resize,
}: AiTutorDrawerProps) {
  const widthPx = resize?.width ?? 448;
  const gateway = useAgentGateway();
  const [inputText, setInputText] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const panelRef = useTutorPanelFocus(isOpen, mounted, Boolean(context));

  const activeTab = useStudySessionStore((s) => s.activeTab);
  const profile = useUserProfileStore((s) => s.profile);

  const buildSnapshot = useCallback((): Partial<ContextSnapshot> | undefined => {
    if (!context) return undefined;
    return buildTutorClientSnapshot(context, activeTab, {
      targetLanguage: normalizeTutorLanguage(profile.targetLanguage),
    });
  }, [context, activeTab, profile.targetLanguage]);

  const {
    approval,
    messages,
    setMessages,
    isTyping,
    setIsTyping,
    activeStreamMsgIdRef,
    attachStreamToMessage,
    interruptStream,
    retryOfflineMessage,
  } = useTutorStream({ gateway, buildSnapshot });

  const bootstrappedRef = useRef<string | null>(null);
  useEffect(() => () => { bootstrappedRef.current = null; }, []);


  useEffect(() => {
    // 关闭时不清 bootstrappedRef，避免再次打开同一题时重跑 bootstrap 冲掉本地气泡
    if (!isOpen || !context) return;

    const track = normalizeTutorLanguage(profile.targetLanguage);
    const sessionKey = JSON.stringify([profile.userId, track, context]);
    if (bootstrappedRef.current === sessionKey) return;
    if (bootstrappedRef.current !== null) interruptStream();
    bootstrappedRef.current = sessionKey;

    sound.playClick();
    setInputText('');
    setIsTyping(false);
    activeStreamMsgIdRef.current = null;

    const createdAt = Date.now();
    if (gateway.isConnected) {
      const aiMsgId = `ai-boot-${createdAt}`;
      activeStreamMsgIdRef.current = aiMsgId;
      setMessages([
        {
          id: aiMsgId,
          sender: 'ai',
          text: '',
          createdAt,
          isStreaming: true,
        },
      ]);
      setIsTyping(true);
      const prompt = buildTutorBootstrapPrompt(track, context);
      attachStreamToMessage(aiMsgId, prompt, 'EXPLAIN');
      return;
    }

    setMessages([
      {
        id: 'msg-init',
        sender: 'ai',
        text: buildTutorOpeningGreeting(track, context, true),
        createdAt,
        offline: true,
        retryInput: buildTutorBootstrapPrompt(track, context),
      },
    ]);
  }, [isOpen, context, gateway.isConnected, attachStreamToMessage, profile.targetLanguage, interruptStream]);

  // 列表内粘底滚动（用户上翻后不强制拉回），容器不再全局 scrollIntoView

  // Esc 关闭（非模态，无焦点陷阱）
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panelRef.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const handleInterrupt = () => {
    interruptStream();
  };

  const handleSendMessage = (textToSend?: string) => {
    const content = (textToSend || inputText).trim();
    if (!content || isTyping) return;

    sound.playClick();
    const createdAt = Date.now();
    const userMsgId = `user-${createdAt}`;
    const aiMsgId = `ai-${createdAt}`;
    activeStreamMsgIdRef.current = aiMsgId;

    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        sender: 'user',
        text: content,
        createdAt,
      },
      {
        id: aiMsgId,
        sender: 'ai',
        text: '',
        createdAt,
        isStreaming: true,
      },
    ]);
    setInputText('');
    setIsTyping(true);

    if (gateway && gateway.isConnected) {
      attachStreamToMessage(aiMsgId, content, 'EXPLAIN');
      return;
    }

      const track = normalizeTutorLanguage(profile.targetLanguage);
      const replyText = buildTutorOfflineReply(track, content, context?.skillTag);

      setMessages((prev) =>
        prev.map((m) =>
          m.id === aiMsgId
            ? {
                ...m,
                text: replyText,
                isStreaming: false,
                offline: true,
                retryInput: content,
              }
            : m
        )
      );
      setIsTyping(false);
      activeStreamMsgIdRef.current = null;
  };

  const track = normalizeTutorLanguage(profile.targetLanguage);
  const tutorCopy = getTutorTrackCopy(track);
  const handleQuizMe = () => {
    handleSendMessage(buildQuizMePrompt(context?.skillTag));
  };
  const handleExpandAsk = () => {
    handleSendMessage(buildExpandAskPrompt(context?.skillTag));
  };

  if (!mounted || !context) {
    return null;
  }

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="题目导师"
      aria-hidden={!isOpen}
      inert={!isOpen}
      className="relative h-[52%] min-h-0 w-full shrink-0 flex-col overflow-hidden border-t border-line bg-surface outline-none @min-[54rem]/study:h-full @min-[54rem]/study:w-[min(var(--question-width),45%)] @min-[54rem]/study:border-l @min-[54rem]/study:border-t-0"
      style={{ '--question-width': widthPx + 'px', display: isOpen ? 'flex' : 'none' } as React.CSSProperties}
    >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整题目导师宽度"
          tabIndex={isOpen ? 0 : -1}
          className="absolute inset-y-0 left-0 z-20 hidden @min-[54rem]/study:block w-1.5 touch-none cursor-ew-resize hover:bg-selection focus-visible:bg-action"
          {...resize?.handle}
        />
        <TutorDrawerHeader
          trackName={tutorCopy.trackName}
          context={context}
          language={track}
          isGatewayConnected={gateway.isConnected}
          onClose={onClose}
        />

        <TutorMessageList
          messages={messages}
          track={track}
          isTyping={isTyping}
          messagesEndRef={messagesEndRef}
          onChipSend={(q) => handleSendMessage(q)}
          onRetryOffline={retryOfflineMessage}
          onInterrupt={handleInterrupt}
        />

        {approval ? <section role="alert" className="max-h-[38%] shrink-0 space-y-2 overflow-y-auto border-t border-line bg-paper-soft p-3 text-sm">
          <p className="font-medium">需要确认 · {approval.action}</p>
          <p className="break-words text-ink-muted">{approval.description}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => gateway.respondApproval(approval.approvalId, 'accept', 'learning')}>允许</Button>
            <Button size="sm" variant="outline" onClick={() => gateway.respondApproval(approval.approvalId, 'decline', 'learning')}>拒绝</Button>
          </div>
        </section> : <TutorComposer
          isTyping={isTyping}
          inputText={inputText}
          onInputChange={setInputText}
          onQuizMe={handleQuizMe}
          onExpandAsk={handleExpandAsk}
          onSend={() => handleSendMessage()}
          onInterrupt={handleInterrupt}
        />}
    </aside>
  );
}
