import { useCallback, useMemo } from 'react';
import { createTutorSession } from '../../stores/tutor-session.js';
import { useStore } from 'zustand';
import { toast } from 'sonner';
import type { ContextSnapshot } from '../../lib/tutor-context.js';
import type { useAgentGateway } from '../../hooks/useAgentGateway.js';
import { sound } from '../../utils/audio.js';
import type { StreamTurnOptions } from '../../lib/gateway-client.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { coachScopeOf, usePreferencesStore } from '../../stores/usePreferencesStore.js';

type Gateway = ReturnType<typeof useAgentGateway>;

export interface TutorStreamMessage {
  id: string;
  sender: 'ai' | 'user';
  text: string;
  createdAt: number;
  isStreaming?: boolean;
  reasoning?: string;
  /** 本轮 AI 输出来源（网关结构化执行摘要）：直出 / 本地回退 / 未请求模型 */
  source?: 'streamed' | 'fallback' | 'not_requested';
  /** 离线兜底内容：网关恢复后可一键重发转真 AI */
  offline?: boolean;
  failed?: boolean;
  retryInput?: string;
  /** 本轮模型调用过的工具（调用即记名，完成即标 done，过程透明）。 */
  toolCalls?: Array<{ callId?: string; toolName: string; done?: boolean }>;
}

type Approval = Parameters<NonNullable<StreamTurnOptions['onApprovalRequest']>>[0];

function createQuestionSession(key: string | undefined) {
  return {
    ...createTutorSession<TutorStreamMessage, Approval>(key),
    activeStreamMsgIdRef: { current: null as string | null },
    streamEpoch: { current: 0 },
  };
}

// The learning lane owns one active question. A view subscribing again to the
// same question must not submit another bootstrap prompt.
let currentQuestion: ReturnType<typeof createQuestionSession> | undefined;

interface UseTutorStreamOptions {
  sessionKey?: string;
  gateway: Gateway;
  buildSnapshot: () => Partial<ContextSnapshot> | undefined;
}

// 短问题直接提问，长问题在末尾追加【追问】预测指令。
const SHORT_PROMPT_MAX = 24;
// 追问室所有在线 EXPLAIN 发送统一追加：让模型预测用户接下来最可能问的短问题。
const PREDICTED_FOLLOWUP_SUFFIX =
  '\n\n【输出要求追加】回答末尾另起一段：先单独写一行【追问】，然后写 3 行，预测我接下来最可能想问的短问题（每行一个，以问号结尾，不展开讲解）。';

/**
 * 题目导师流引擎：消息列表/输入态/活动流 ID + 网关流式挂载。
 * 发送/重试/中断等编排留在容器，绘制下沉 ai-tutor 展示组件。
 */
export function useTutorStream({ gateway, buildSnapshot, sessionKey }: UseTutorStreamOptions) {
  const session = useMemo(() =>
    sessionKey && currentQuestion?.key === sessionKey ? currentQuestion : createQuestionSession(sessionKey),
    [sessionKey]);
  const { approvals, messages, isTyping } = useStore(session.store);
  const { activeStreamMsgIdRef, streamEpoch, setApprovals, setMessages, setIsTyping } = session;
  const beginQuestion = useCallback(() => {
    if (currentQuestion === session) return false;
    if (currentQuestion) {
      currentQuestion.streamEpoch.current++;
      if (currentQuestion.activeStreamMsgIdRef.current) gateway.interruptTurn('learning');
    }
    currentQuestion = session;
    return true;
  }, [session, gateway]);

  const attachStreamToMessage = useCallback(
    (aiMsgId: string, input: string, intent: 'EXPLAIN' | 'FREE_COACH' = 'EXPLAIN') => {
      if (!gateway.isConnected) return false;
      const epoch = ++streamEpoch.current;
      activeStreamMsgIdRef.current = aiMsgId;
      const isCurrent = () => streamEpoch.current === epoch;

      const snapshot = buildSnapshot();
      const profile = useUserProfileStore.getState().profile;
      const prefs = usePreferencesStore.getState();
      const language = snapshot?.targetLanguage ?? profile.targetLanguage;
      const scope = coachScopeOf(prefs, language);
      const runtimeId = scope.runtimeId || prefs.agentRuntimeId;
      const topic = JSON.stringify([profile.userId, language, runtimeId, snapshot?.focus?.questionType ?? snapshot?.focus?.skillTag]);
      const threadId = prefs.questionThreads[topic];
      setApprovals([]);

      return gateway.sendTurnStream({
        // 短问题直接发送；长问题追加【追问】预测指令。
        input:
          input.length > SHORT_PROMPT_MAX ? input + PREDICTED_FOLLOWUP_SUFFIX : input,
        intent,
        contextSnapshot: snapshot,
        agentOptions: {
          lane: 'learning',
          ephemeral: false, runtimeId, approvalPolicy: scope.approvalPolicy || 'never',
          ...(scope.modelId ? { model: scope.modelId } : {}),
          ...(scope.effort ? { effort: scope.effort } : {}),
          ...(threadId ? { threadId } : {}),
        },
        onApprovalRequest: info => {
          if (isCurrent()) setApprovals(prev => [...prev, info]);
        },
        onApprovalResolved: info => {
          if (isCurrent()) setApprovals(prev => prev.filter(item => item.approvalId !== info.approvalId));
        },
        onDelta: (_delta, accumulated) => {
          if (!isCurrent()) return;
          setMessages((prev) =>
            prev.map((m) => (m.id === aiMsgId ? { ...m, text: accumulated } : m))
          );
        },
        onReasoningDelta: (_delta, accumulated) => {
          if (!isCurrent()) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId ? { ...m, reasoning: accumulated } : m
            )
          );
        },
        onToolCall: (info) => {
          if (!isCurrent()) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId
                ? {
                    ...m,
                    toolCalls: [
                      ...(m.toolCalls ?? []),
                      {
                        ...(info.callId ? { callId: info.callId } : {}),
                        toolName: info.toolName,
                        done: false,
                      },
                    ],
                  }
                : m
            )
          );
        },
        onComplete: (data) => {
          if (!isCurrent()) return;
          streamEpoch.current++;
          setApprovals([]);
          if (data.status === 'COMPLETED' && !data.failure) sound.playCorrect();
          setIsTyping(false);
          activeStreamMsgIdRef.current = null;
          if (data.threadId) prefs.rememberQuestionThread(topic, data.threadId);
          const outcome = data.outcome;
          const source =
            outcome === 'streamed'
              ? ('streamed' as const)
              : outcome === 'fallback'
                ? ('fallback' as const)
                : ('not_requested' as const);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId
                ? {
                    ...m,
                    text: data.finalOutput || data.failure?.userMessage || m.text,
                    isStreaming: false,
                    source,
                    toolCalls: (m.toolCalls ?? []).map((t) => ({ ...t, done: true })),
                  }
                : m
            )
          );
        },
        onError: (error) => {
          if (!isCurrent()) return;
          streamEpoch.current++;
          setApprovals([]);
          setIsTyping(false);
          activeStreamMsgIdRef.current = null;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId
                ? {
                    ...m,
                    text:
                      m.text || (error instanceof Error ? error.message : '导师回复失败，请检查连接后重试。'),
                    isStreaming: false,
                    failed: true,
                    retryInput: input,
                  }
                : m
            )
          );
        },
      });
    },
    [gateway, buildSnapshot, session]
  );

  const interruptStream = useCallback(() => {
    if (activeStreamMsgIdRef.current) gateway.interruptTurn('learning');
  }, [gateway, session]);

  /** 离线兜底气泡一键重发：网关恢复后转真 AI，仍未连通则提示重连。 */
  const retryOfflineMessage = useCallback(
    (msg: { id: string; text: string; retryInput?: string }) => {
      if (!msg.retryInput || activeStreamMsgIdRef.current) return;
      if (!gateway.isConnected) {
        gateway.connect();
        toast.info('正在重新连接…连通后可再点一次重发。');
        return;
      }
      sound.playClick();
      setIsTyping(true);
      activeStreamMsgIdRef.current = msg.id;
      const createdAt = Date.now();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id ? { ...m, createdAt, text: '', isStreaming: true, offline: false, failed: false } : m
        )
      );
      attachStreamToMessage(msg.id, msg.retryInput, 'EXPLAIN');
    },
    [gateway, attachStreamToMessage]
  );

  return {
    beginQuestion,
    approval: approvals[0],
    messages,
    setMessages,
    isTyping,
    setIsTyping,
    activeStreamMsgIdRef,
    attachStreamToMessage,
    interruptStream,
    retryOfflineMessage,
  };
}
