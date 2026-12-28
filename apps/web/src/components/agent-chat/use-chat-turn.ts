import type { TurnCompletedPayload } from '../../lib/gateway-client.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { useAgentGateway } from '../../hooks/useAgentGateway.js';
import { markToolCallsDone, mapThreadItemsToBubbles } from '../../lib/chat-transcript.js';
import type { VoiceClip } from '@lexdistill/shared';
import { sound, speechStudio } from '../../utils/audio.js';
import { buildTutorOfflineReply } from '../../copy/tutor-track-copy.js';
import { AGENT_QUERY_KEYS } from '../../queries/useAgentQueries.js';
import type { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage, AgentTurnHealth } from './chat-shared.js';
import { makeMessageStreamHandlers } from './chat-stream-handlers.js';
import { useQueueDrain, resolveApprovalStatus } from './use-queue-drain.js';

/** P2-1 拆分 + R07：自由导师直接发送/重试/审批/中断；队列排空见 useQueueDrain。 */

/** 传输层英文错误转中文安抚（原文落气泡会吓到用户；右上重试入口保持可用）。 */
function friendlyTurnError(err: unknown, fallback: string): string {
  const e = err as { userMessage?: string; message?: string } | undefined;
  const raw = e?.userMessage || e?.message || '';
  if (!raw) return fallback;
  if (raw === 'Gateway is not connected' || /gateway.*not connected/i.test(raw)) {
    return '导师服务未连接，消息未发出；请检查连接后重试。';
  }
  return raw;
}

type Gateway = ReturnType<typeof useAgentGateway>;
type QueryClient = ReturnType<typeof useQueryClient>;

export interface ChatTurnDeps {
  gateway: Gateway;
  runtimeId: string;
  visible?: boolean;
  busy: boolean;
  setBusy: (v: boolean) => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setAgentTurnHealth: (h: AgentTurnHealth) => void;
  queueDrainRef: React.MutableRefObject<boolean>;
  lastCoachPromptRef: React.MutableRefObject<string | null>;
  snapshot: () => Record<string, unknown>;
  track: 'ja' | 'en' | 'ko';
  setInput: (v: string) => void;
  coachModelId: string;
  coachEffort: string;
  coachApprovalPolicy: string;
  coachThreadId: string;
  coachPersistThread: boolean;
  setCoachThreadId: (v: string) => void;
  queryClient: QueryClient;
  refetchAgentStatus: () => void;
}

export function useChatTurn(deps: ChatTurnDeps) {
  const [usagePercent, setUsagePercent] = useState<number | null>(null);
  const turnEpochRef = useRef(0);
  const runningRef = useRef(false);
  const voiceActive = useRef(false);
  const queueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveDeps = useRef(deps);
  liveDeps.current = deps;
  useLayoutEffect(() => () => {
    turnEpochRef.current++;
    if (queueTimerRef.current !== null) clearTimeout(queueTimerRef.current);
    if (runningRef.current) {
      speechStudio.stop();
      liveDeps.current.gateway.interruptTurn('coach');
    }
  }, []);
  const {
    gateway,
    runtimeId,
    busy,
    setBusy,
    setMessages,
    setAgentTurnHealth,
    queueDrainRef,
    lastCoachPromptRef,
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
  } = deps;

  const recordAgentTurnCompletion = useCallback(
    (data: TurnCompletedPayload) => {
      const usage = data.contextUsage;
      setUsagePercent(usage && usage.size > 0 && usage.used >= 0
        ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : null);
      if (data.status === 'INTERRUPTED' || data.status === 'FAILED') {
        setMessages(prev => prev.map(m => m.approval?.status === 'pending'
          ? { ...m, approval: { ...m.approval, status: 'cancelled' } } : m));
      }
      if (data.status === 'INTERRUPTED') {
        setAgentTurnHealth({ state: 'idle' });
        return;
      }
      const { outcome } = data;
      const failMessage = data.failure?.userMessage;
      if (outcome === 'fallback' && data.status !== 'FAILED') {
        setAgentTurnHealth({
          state: 'fallback',
          message: failMessage || 'AI 导师本轮未完成，已使用本地学习提示。',
        });
        void refetchAgentStatus();
        return;
      }
      if (data.status === 'FAILED' || data.failure) {
        setAgentTurnHealth({
          state: 'failed',
          message: failMessage || '本轮请求未完成，请重试。',
        });
        void refetchAgentStatus();
        return;
      }
      setAgentTurnHealth({ state: data.status === 'COMPLETED' ? 'healthy' : 'idle' });
    },
    [setAgentTurnHealth, refetchAgentStatus, setMessages]
  );

  const { startQueuedTurn } = useQueueDrain({
    turnEpochRef,
    runningRef,
    queueTimerRef,
    gateway,
    queueDrainRef,
    setMessages,
    setBusy,
    setAgentTurnHealth,
    recordAgentTurnCompletion,
    coachThreadId,
    setCoachThreadId,
    queryClient,
    coachApprovalPolicy,
    refetchAgentStatus,
  });

  const send = useCallback(
    async (raw: string, audio?: VoiceClip) => {
      const text = raw.trim();
      if (audio && (busy || runningRef.current || !gateway.isConnected)) {
        toast.error('录音未发送，请确认连接并等待上一轮结束。');
        return;
      }
      if (!text && !audio) return;
      const createdAt = Date.now();

      // 生成中：注入 turn/steer，不新开一轮
      if (busy) {
        if (!gateway.isConnected) return;
        sound.playClick();
        setInput('');
        const epoch = turnEpochRef.current;
        const accepted = await gateway.steerTurn(text, 'coach');
        if (epoch !== turnEpochRef.current) return;
        setMessages(prev => [...prev, accepted
          ? { id: `steer_${createdAt}`, createdAt, role: 'user', text: `↗ ${text}` }
          : { id: `steer_failed_${createdAt}`, createdAt, role: 'system', text: `追加未获确认，可检查本轮回复后排队发送。原文　${text}` }]);
        return;
      }

      sound.playClick();
      setInput('');
      const userId = `u_${createdAt}`;
      const aiId = `a_${createdAt}`;
      setMessages((prev) => [
        ...prev,
        { id: userId, createdAt, role: 'user', text: audio ? '【原音】' + text : text },
        { id: aiId, createdAt, role: 'assistant', text: '', reasoning: '', streaming: true, toolCalls: [] },
      ]);
      setBusy(true);
      setAgentTurnHealth({ state: 'running' });
      // Replaying just the caption would silently turn a recording into a text-only retry.
      lastCoachPromptRef.current = audio || /^\/agent(?:\s|$)/.test(text) ? null : text;
      voiceActive.current = !!audio;

      if (!gateway.isConnected) {
        const offline = buildTutorOfflineReply(track, text);
        setAgentTurnHealth({ state: 'failed', message: '导师服务未连接，消息未发出。' });
        setMessages((prev) =>
          prev.map((m) => (m.id === aiId ? { ...m, text: offline, streaming: false } : m))
        );
        setBusy(false);
        return;
      }

      const epoch = ++turnEpochRef.current;
      runningRef.current = true;
      const isCurrent = () => turnEpochRef.current === epoch;
      const stream = makeMessageStreamHandlers(aiId, setMessages, isCurrent);
      gateway.sendTurnStream({
        input: text,
        ...(audio ? { audio } : {}),
        intent: 'FREE_COACH',
        contextSnapshot: snapshot(),
        agentOptions: {
          lane: 'coach',
          ephemeral: !coachPersistThread,
          ...(coachModelId ? { model: coachModelId } : {}),
          ...(coachEffort ? { effort: coachEffort } : {}),
          ...(coachApprovalPolicy ? { approvalPolicy: coachApprovalPolicy } : {}),
          ...(coachThreadId ? { threadId: coachThreadId } : { fresh: true }),
          runtimeId,
        },
        ...stream,
        onApprovalRequest: (info) => {
          if (!isCurrent()) return;
          const requestedAt = Date.now();
          setMessages((prev) => [
            ...prev,
            {
              id: `appr_${info.approvalId}`,
              role: 'approval',
              createdAt: requestedAt,
              text: info.description,
              approval: {
                approvalId: info.approvalId,
                action: info.action,
                description: info.description,
                riskLevel: info.riskLevel,
                status: 'pending',
                ...(typeof info.expiresAt === 'number'
                  ? { expiresAt: info.expiresAt }
                  : {}),
              },
            },
          ]);
        },
        onApprovalResolved: (info) => {
          if (!isCurrent()) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.approval?.approvalId !== info.approvalId || !m.approval) return m;
              if (m.approval.status !== 'pending') return m;
              return { ...m, approval: { ...m.approval, status: resolveApprovalStatus(info) } };
            })
          );
        },
        onComplete: (data) => {
          if (!isCurrent()) return;
          const finishedEpoch = ++turnEpochRef.current;
          runningRef.current = false;
          voiceActive.current = false;
          recordAgentTurnCompletion(data);
          if (data.threadId) {
            setCoachThreadId(data.threadId);
            void queryClient.invalidateQueries({ queryKey: AGENT_QUERY_KEYS.SESSIONS });
            void queryClient.invalidateQueries({
              queryKey: [...AGENT_QUERY_KEYS.QUEUE, data.threadId],
            });
          }
          setMessages((prev) => data.restoredItems
            ? [...mapThreadItemsToBubbles(data.restoredItems), { id: aiId, createdAt, role: 'system', text: data.finalOutput }]
            : prev.map((m) => {
              if (m.id !== aiId) return m;
              const next: ChatMessage = {
                ...m,
                text: data.finalOutput || data.failure?.userMessage || m.text,
                streaming: false,
              };
              const doneCalls = markToolCallsDone(m.toolCalls);
              if (doneCalls) next.toolCalls = doneCalls;
              if (data.source) next.source = data.source;
              return next;
            })
          );
          setBusy(false);
          if (data.status === 'COMPLETED' && (data.queueRemaining ?? 0) > 0) {
            queueTimerRef.current = setTimeout(() => {
              queueTimerRef.current = null;
              if (turnEpochRef.current === finishedEpoch) startQueuedTurn(undefined, data.threadId);
            }, 80);
          }
        },
        onError: (err) => {
          if (!isCurrent()) return;
          turnEpochRef.current++;
          runningRef.current = false;
          voiceActive.current = false;
          const msg = friendlyTurnError(err, '导师服务暂时不可用，请稍后重试。');
          setAgentTurnHealth({ state: 'failed', message: msg });
          void refetchAgentStatus();
          setMessages((prev) =>
            prev.map((m) => (m.id === aiId ? { ...m, text: msg, streaming: false } : m))
          );
          setBusy(false);
        },
      });
    },
    [
      busy,
      runtimeId,
      gateway,
      setInput,
      setMessages,
      setBusy,
      setAgentTurnHealth,
      lastCoachPromptRef,
      track,
      snapshot,
      coachPersistThread,
      coachModelId,
      coachEffort,
      coachApprovalPolicy,
      coachThreadId,
      setCoachThreadId,
      queryClient,
      startQueuedTurn,
      recordAgentTurnCompletion,
      refetchAgentStatus,
    ]
  );

  const retryLastAgentTurn = useCallback(() => {
    const prompt = lastCoachPromptRef.current;
    if (!prompt || busy) return;
    void send(prompt);
  }, [lastCoachPromptRef, busy, send]);

  const respondApproval = useCallback(
    (approvalId: string, decision: 'accept' | 'acceptForSession' | 'decline') => {
      sound.playClick();
      gateway.respondApproval(approvalId, decision);
      setMessages((prev) =>
        prev.map((m) =>
          m.approval?.approvalId === approvalId && m.approval
            ? {
                ...m,
                approval: {
                  ...m.approval,
                  status: resolveApprovalStatus({ decision }),
                },
              }
            : m
        )
      );
    },
    [gateway, setMessages]
  );

  const interrupt = useCallback(() => {
    if (queueTimerRef.current !== null) clearTimeout(queueTimerRef.current);
    queueTimerRef.current = null;
    speechStudio.stop();
    queueDrainRef.current = false;
    if (!gateway.interruptTurn('coach') && runningRef.current) {
      setAgentTurnHealth({ state: 'failed', message: '停止请求未送达。' });
    }
  }, [queueDrainRef, gateway, setAgentTurnHealth]);

  useEffect(() => {
    if (deps.visible === false && voiceActive.current && runningRef.current) {
      voiceActive.current = false;
      interrupt();
    }
  }, [deps.visible, interrupt]);

  return { usagePercent, recordAgentTurnCompletion, startQueuedTurn, send, retryLastAgentTurn, respondApproval, interrupt };
}
