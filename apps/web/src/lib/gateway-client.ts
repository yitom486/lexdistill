import { TurnRecovery, unknownResult } from './turn-recovery.js';
import { toast } from 'sonner';
import {
  WsEventTypes,
  TurnReceiptSchema,
  type VocabularyExplanationTarget,
  type WsEventType,
  type TurnExecutionSummary,
  type WsEnvelope,
  type GeneratedQuestion,
} from '@lexdistill/protocol';
import { generateId, type VoiceClip } from '@lexdistill/shared';
import { useGatewayStore } from '../stores/useGatewayStore.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { emitAgentInvalidate } from '../queries/useAgentQueries.js';

export const DEFAULT_GATEWAY_WS_URL = 'ws://localhost:8080/ws';
export const DEFAULT_GATEWAY_USER_ID = 'student_web_01';

export interface StreamTurnOptions {
  input: string;
  audio?: VoiceClip;
  intent?:
    | 'EXPLAIN'
    | 'GENERATE_QUIZ'
    | 'GRADE'
    | 'DRILL_KANA'
    | 'DRILL_HANGUL'
    | 'REVIEW_MISTAKES'
    | 'FREE_COACH'
    | undefined;
  contextSnapshot?: unknown;
  agentOptions?: {
    model?: string;
    effort?: string;
    approvalPolicy?: string;
    threadId?: string;
    fresh?: boolean;
    ephemeral?: boolean;
    /** 普通会话可显式收窄只读工具，固定任务由网关决定 */
    tools?: string[];
    /** 固定任务 id（网关按中央目录解析；旧网关忽略本字段，仍用 tools） */
    task?: string;
    vocabularyTarget?: VocabularyExplanationTarget;
    /** Agent 运行时 id（网关按 runtime 选池适配器） */
    runtimeId?: string;
    /** coach=聊天界面；learning=出题/批改/题目导师（与聊天隔离） */
    lane?: 'coach' | 'learning';
  };
  onStart?: () => void;
  onDelta: (delta: string, accumulated: string) => void;
  onReasoningDelta?: (delta: string, accumulated: string) => void;
  onToolCall?: (info: {
    callId?: string;
    toolName: string;
    arguments?: Record<string, unknown>;
  }) => void;
  onApprovalRequest?: (info: {
    approvalId: string;
    action: string;
    description: string;
    riskLevel: string;
    expiresAt?: number;
  }) => void;
  onApprovalResolved?: (info: {
    approvalId: string;
    decision: string;
    reason?: string;
  }) => void;
  onComplete: (data: TurnExecutionSummary & {
    finalOutput: string;
    recovered?: boolean;
    restoredItems?: import('./chat-transcript.js').ThreadItemLike[];
    toolResults?: unknown;
    /** 网关侧非致命提醒（如模型被替换为运行时默认），前端 toast 明示，不静默。 */
    toolWarnings?: string[] | undefined;
    /** ACP 上下文用量（usage_update 只读透传；配额类无 ACP 对应物）。 */
    contextUsage?: { used: number; size: number } | undefined;
  }) => void;
  onError?: (err: unknown) => void;
}

export interface StreamQueueStartOptions {
  threadId: string;
  queuedSubmissionId?: string;
  approvalPolicy?: string;
  lane?: 'coach' | 'learning';
  onStart?: () => void;
  onDelta: (delta: string, accumulated: string) => void;
  onReasoningDelta?: (delta: string, accumulated: string) => void;
  onToolCall?: StreamTurnOptions['onToolCall'];
  onApprovalRequest?: StreamTurnOptions['onApprovalRequest'];
  onApprovalResolved?: StreamTurnOptions['onApprovalResolved'];
  onComplete: StreamTurnOptions['onComplete'];
  onError?: (err: unknown) => void;
}

/** AGENT_TURN_COMPLETED payload 的前端消费视图（与 StreamTurnOptions.onComplete 入参同源）。 */
export type TurnCompletedPayload = Parameters<StreamTurnOptions['onComplete']>[0];

/** 从未知形状的 WS payload 中安全读取字符串字段（缺失/非字符串一律 undefined）。 */
function payloadStringField(payload: unknown, key: string): string | undefined {
  if (typeof payload === 'object' && payload !== null && key in payload) {
    const value = (payload as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

type ActiveStream = {
  id: string;
  stopping?: boolean;
  lane: 'coach' | 'learning';
  onStart?: (() => void) | undefined;
  onDelta: (delta: string, accumulated: string) => void;
  onReasoningDelta?: ((delta: string, accumulated: string) => void) | undefined;
  onToolCall?: ((info: {
    callId?: string;
    toolName: string;
    arguments?: Record<string, unknown>;
  }) => void) | undefined;
  onApprovalRequest?: StreamTurnOptions['onApprovalRequest'];
  onApprovalResolved?: StreamTurnOptions['onApprovalResolved'];
  onComplete: (data: TurnCompletedPayload) => void;
  onError?: ((err: unknown) => void) | undefined;
  accumulatedText: string;
  accumulatedReasoning: string;
};

/** 通用 WS 事件订阅（旁路通知用，如 import.enrich.*；Turn 流仍走专属回调）。 */
export type WsEventHandler = (envelope: WsEnvelope) => void;

export interface GatewayClientOptions {
  url?: string;
  userId?: string;
  autoConnect?: boolean;
}

/**
 * 无 React 的 Gateway WS 单例：连接 / 会话 / 流式 Turn / 学习命令。
 * UI 经 Zustand（连接态）+ hooks / TanStack Mutation 消费，禁止业务组件自建 WebSocket。
 */
export class GatewayClient {
  private ws: WebSocket | null = null;
  private sessionId: string | null = null;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private pingSentAt = 0;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly streams = new Map<string, ActiveStream>();

  private readonly steering = new Map<string, (accepted: boolean) => void>();

  private readonly recovery = new TurnRecovery();
  private recoveryToken: string | undefined;

  private resetConnection(unexpected = false) {
    const previous = this.sessionId;
    const token = this.recoveryToken;
    this.recoveryToken = undefined;
    this.pingSentAt = 0;
    useGatewayStore.getState().patch({ sessionId: null, latencyMs: null, isConnected: false });
    for (const settle of this.steering.values()) settle(false);
    this.sessionId = null;
    const pending = [...this.streams.values()];
    this.streams.clear();
    if (unexpected && previous && token && pending.length) this.recovery.hold(token, previous, pending);
    else for (const stream of pending) unknownResult(stream);
    if (!unexpected) this.recovery.settle([]);
  }
  private started = false;
  private eventSubscribers = new Map<string, Set<WsEventHandler>>();
  private options: Required<GatewayClientOptions> = {
    url: DEFAULT_GATEWAY_WS_URL,
    userId: DEFAULT_GATEWAY_USER_ID,
    autoConnect: true,
  };

  public configure(opts: GatewayClientOptions = {}): void {
    const changed = (opts.url !== undefined && opts.url !== this.options.url) ||
      (opts.userId !== undefined && opts.userId !== this.options.userId);
    const reconnect = changed && this.started && !!(this.ws || this.reconnectTimeout);
    if (changed) this.disconnect();
    this.options = {
      url: opts.url ?? this.options.url,
      userId: opts.userId ?? this.options.userId,
      autoConnect: opts.autoConnect ?? this.options.autoConnect,
    };
    if (reconnect && this.options.autoConnect) this.connect();
  }

  /** App 根挂载一次：等档案水合后再连，避免默认 en 抢跑 */
  public start(opts?: GatewayClientOptions): void {
    if (opts) this.configure(opts);
    if (this.started) return;
    this.started = true;

    const boot = () => {
      if (this.started && this.options.autoConnect) this.connect();
    };

    if (useUserProfileStore.persist.hasHydrated()) {
      boot();
      return;
    }
    useUserProfileStore.persist.onFinishHydration(boot);
  }

  public stop(): void {
    this.started = false;
    this.disconnect({ clearReconnect: true });
  }

  public get isConnected(): boolean {
    return !!this.sessionId && this.ws?.readyState === WebSocket.OPEN;
  }

  public getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * 按事件类型订阅旁路通知（返回退订函数）。
   * 供 hooks 层使用；业务组件禁止直连本单例（经 hook 消费）。
   */
  public subscribe(type: string, handler: WsEventHandler): () => void {
    let set = this.eventSubscribers.get(type);
    if (!set) {
      set = new Set();
      this.eventSubscribers.set(type, set);
    }
    set.add(handler);
    return () => {
      const live = this.eventSubscribers.get(type);
      if (live) {
        live.delete(handler);
        if (live.size === 0) this.eventSubscribers.delete(type);
      }
    };
  }

  private dispatchToSubscribers(envelope: WsEnvelope): void {
    const set = this.eventSubscribers.get(envelope.type);
    if (!set || set.size === 0) return;
    for (const handler of [...set]) {
      try {
        handler(envelope);
      } catch {
        // 订阅者异常不影响主分发
      }
    }
  }

  public connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    useGatewayStore.getState().patch({ isConnecting: true, lastError: null });

    try {
      const ws = new WebSocket(this.options.url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        if (this.reconnectTimeout) {
          clearTimeout(this.reconnectTimeout);
          this.reconnectTimeout = null;
        }

        const profile = useUserProfileStore.getState().profile;
        this.sendRaw({
          version: '1.0',
          id: generateId('msg'),
          sessionId: 'init_req',
          type: WsEventTypes.CLIENT_SESSION_INIT,
          payload: {
            userId: this.options.userId,
            receiptRecovery: true,
            recover: this.recovery.request(),
            targetLanguage: profile.targetLanguage || 'en',
            targetLevel: profile.overallLevel || 'B1',
          },
          timestamp: Date.now(),
        });

        if (this.pingInterval) clearInterval(this.pingInterval);
        this.pingInterval = setInterval(() => {
          if (this.ws === ws && this.sessionId && ws.readyState === WebSocket.OPEN) {
            this.pingSentAt = Date.now();
            this.sendRaw({
              version: '1.0',
              id: generateId('msg'),
              sessionId: this.sessionId ?? 'active_session',
              type: WsEventTypes.CLIENT_PING,
              payload: {},
              timestamp: Date.now(),
            });
          }
        }, 15_000);
      };

      ws.onmessage = (event) => {
        if (this.ws === ws) this.handleMessage(event.data.toString());
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.resetConnection(this.started && this.options.autoConnect);
        useGatewayStore.getState().patch({
          isConnected: false,
          isConnecting: false,
        });
        if (this.pingInterval) {
          clearInterval(this.pingInterval);
          this.pingInterval = null;
        }
        if (this.options.autoConnect && this.started) {
          if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
          this.reconnectTimeout = setTimeout(() => this.connect(), 3000);
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        useGatewayStore.getState().patch({
          isConnected: false,
          isConnecting: false,
          lastError: 'Gateway WebSocket 连接异常',
        });
      };
    } catch {
      useGatewayStore.getState().patch({
        isConnected: false,
        isConnecting: false,
        lastError: '无法创建 Gateway 连接',
      });
      if (this.options.autoConnect && this.started) {
        if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
        this.reconnectTimeout = setTimeout(() => this.connect(), 3000);
      }
    }
  }

  public disconnect(opts?: { clearReconnect?: boolean }): void {
    if (opts?.clearReconnect !== false && this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.resetConnection();
    ws?.close();
    useGatewayStore.getState().patch({
      isConnected: false,
      isConnecting: false,
    });
  }

  public sendEnvelope(type: WsEventType, payload: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.sendRaw({
      version: '1.0',
      id: generateId('msg'),
      sessionId: this.sessionId ?? 'active_session',
      type,
      payload,
      timestamp: Date.now(),
    });
    return true;
  }

  private registerStream(options: StreamTurnOptions | StreamQueueStartOptions, lane: ActiveStream['lane']) {
    if (!this.sessionId || this.ws?.readyState !== WebSocket.OPEN) {
      options.onError?.(new Error('Gateway is not connected'));
      return;
    }
    if ([...this.streams.values()].some(stream => stream.lane === lane)) {
      options.onError?.(new Error('此通道还有未结束的回合。'));
      return;
    }
    const id = generateId('turn_req');
    // Do not retain input, recordings or snapshots while awaiting the reply.
    const { onStart, onDelta, onReasoningDelta, onToolCall, onApprovalRequest, onApprovalResolved, onComplete, onError } = options;
    this.streams.set(id, { id, lane, accumulatedText: '', accumulatedReasoning: '',
      onStart, onDelta, onReasoningDelta, onToolCall, onApprovalRequest, onApprovalResolved, onComplete, onError });
    return id;
  }

  public sendTurnStream(options: StreamTurnOptions): boolean {
    const lane = options.agentOptions?.lane ?? (options.intent === 'FREE_COACH' ? 'coach' : 'learning');
    const id = this.registerStream(options, lane);
    if (!id) return false;
    this.sendRaw({
      version: '1.0',
      id,
      sessionId: this.sessionId ?? 'active_session',
      type: WsEventTypes.CLIENT_TURN_SEND,
      payload: {
        userId: this.options.userId,
        input: options.input,
        ...(options.audio ? { audio: options.audio } : {}),
        intent: options.intent ?? 'EXPLAIN',
        contextSnapshot: options.contextSnapshot,
        agentOptions: options.agentOptions,
      },
      timestamp: Date.now(),
    });
    return true;
  }

  /** 启动队列下一项并流式推送（client.queue.start） */
  public startQueueStream(options: StreamQueueStartOptions): boolean {
    const id = this.registerStream(options, options.lane ?? 'coach');
    if (!id) return false;
    this.sendRaw({
      version: '1.0',
      id,
      sessionId: this.sessionId ?? 'active_session',
      type: WsEventTypes.CLIENT_QUEUE_START,
      payload: {
        threadId: options.threadId,
        lane: options.lane ?? 'coach',
        ...(options.queuedSubmissionId
          ? { queuedSubmissionId: options.queuedSubmissionId }
          : {}),
        ...(options.approvalPolicy ? { approvalPolicy: options.approvalPolicy } : {}),
      },
      timestamp: Date.now(),
    });
    return true;
  }

  public interruptTurn(lane?: 'coach' | 'learning'): boolean {
    const matches = [...this.streams.values()].filter(stream => !lane || stream.lane === lane);
    const stream = matches[0];
    if (!stream || matches.length !== 1) return false;
    if (stream.stopping) return true;
    stream.stopping = this.sendEnvelope(WsEventTypes.CLIENT_TURN_INTERRUPT, { lane: stream.lane, turnId: stream.id });
    return stream.stopping;
  }

  public async steerTurn(message: string, lane: 'coach' | 'learning' = 'coach'): Promise<boolean> {
    const text = message.trim();
    const stream = [...this.streams.values()].find(s => s.lane === lane);
    const sessionId = this.sessionId;
    if (!text || !sessionId || !stream || stream.stopping || this.ws?.readyState !== WebSocket.OPEN) return false;
    const id = generateId('steer');
    return new Promise(resolve => {
      const settle = (accepted: boolean) => {
        clearTimeout(timer);
        this.steering.delete(id);
        resolve(accepted);
      };
      const timer = setTimeout(() => settle(false), 15_000);
      this.steering.set(id, settle);
      try {
        this.sendRaw({version:'1.0', id, sessionId, timestamp:Date.now(), type:WsEventTypes.CLIENT_TURN_STEER,
          payload:{ input:text, lane, turnId:stream.id }});
      } catch { settle(false); }
    });
  }

  public respondApproval(
    approvalId: string,
    decision: boolean | 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    lane: 'coach' | 'learning' = 'coach',
  ): boolean {
    const normalized =
      typeof decision === 'boolean' ? (decision ? 'accept' : 'decline') : decision;
    const stream = [...this.streams.values()].find(s => s.lane === lane);
    if (!stream || stream.stopping) return false;
    return this.sendEnvelope(WsEventTypes.CLIENT_APPROVAL_RESPOND, {
      approvalId, turnId: stream.id,
      lane,
      decision: normalized,
      approved: normalized === 'accept' || normalized === 'acceptForSession',
    });
  }

  private sendRaw(envelope: WsEnvelope): void {
    this.ws?.send(JSON.stringify(envelope));
  }

  private handleMessage(raw: string): void {
    try {
      const envelope = JSON.parse(raw) as WsEnvelope;

      if (envelope.type === WsEventTypes.AGENT_TURN_COMPLETED &&
          payloadStringField(envelope.payload, 'status') === 'INITIALIZED') {
        if (this.sessionId || envelope.turnId || typeof envelope.sessionId !== 'string' || !envelope.sessionId.trim()) return;
        const init = envelope.payload as { recoveryToken?: unknown; recovered?: unknown };
        this.sessionId = envelope.sessionId;
        this.recoveryToken = typeof init.recoveryToken === 'string' ? init.recoveryToken : undefined;
        useGatewayStore.getState().patch({
          sessionId: this.sessionId, isConnected: true, isConnecting: false, lastError: null,
        });
        this.recovery.settle(init.recovered);
        return;
      }
      if (!this.sessionId || envelope.sessionId !== this.sessionId) return;
      const pending = envelope.turnId && this.steering.get(envelope.turnId);
      if (pending && envelope.sessionId === this.sessionId) {
        if (envelope.type === WsEventTypes.AGENT_ERROR) pending(false);
        else if (envelope.type === WsEventTypes.AGENT_TURN_COMPLETED &&
          payloadStringField(envelope.payload, 'status') === 'STEER_ACK') pending(true);
        return;
      }
      const stream = envelope.turnId ? this.streams.get(envelope.turnId) : undefined;
      if (envelope.turnId && !stream && envelope.type !== WsEventTypes.AGENT_ERROR) return;
      const lane = payloadStringField(envelope.payload, 'lane');
      if (stream && lane !== undefined && lane !== stream.lane) return;
      if (stream?.stopping && envelope.type !== WsEventTypes.AGENT_TURN_COMPLETED &&
          envelope.type !== WsEventTypes.AGENT_ERROR) return;
      if (envelope.type === WsEventTypes.AGENT_TURN_START) {
        stream?.onStart?.();
      } else if (envelope.type === WsEventTypes.AGENT_TEXT_DELTA) {
        if (stream) {
          const p = envelope.payload as { delta?: unknown; textDelta?: unknown };
          const delta = payloadStringField(p, 'delta') || payloadStringField(p, 'textDelta') || '';
          stream.accumulatedText += delta;
          stream.onDelta(delta, stream.accumulatedText);
        }
      } else if (envelope.type === WsEventTypes.AGENT_REASONING_DELTA) {
        if (stream) {
          const p = envelope.payload as { delta?: unknown };
          const delta = payloadStringField(p, 'delta') || '';
          stream.accumulatedReasoning += delta;
          stream.onReasoningDelta?.(
            delta,
            stream.accumulatedReasoning
          );
        }
      } else if (envelope.type === WsEventTypes.AGENT_TURN_COMPLETED) {
        const status = (envelope.payload as { status?: unknown })?.status;
        if (status === 'INTERRUPT_ACK' || status === 'APPROVAL_ACK' || status === 'STEER_ACK' || status === 'TOOL_RESULT_ACK') return;

        if (status === 'RECORDED') return;
        if (stream) {
          const listener = stream;
          this.streams.delete(listener.id);
          const receipt = TurnReceiptSchema.safeParse(envelope.payload);
          if (!receipt.success) {
            listener.onError?.(new Error('回合结果不完整，请核对会话记录。'));
            return;
          }
          listener.onComplete(envelope.payload as TurnCompletedPayload);
        }
      } else if (envelope.type === WsEventTypes.AGENT_QUEUE_CHANGED) {
        const sessionId = (envelope.payload as { sessionId?: string } | undefined)?.sessionId;
        emitAgentInvalidate({
          kind: 'queue',
          ...(sessionId ? { sessionId } : {}),
        });
      } else if (envelope.type === WsEventTypes.AGENT_APPROVAL_REQUEST) {
        const p = envelope.payload as {
          approvalId?: string;
          action?: string;
          description?: string;
          riskLevel?: string;
          expiresAt?: number;
        };
        if (p?.approvalId) {
          stream?.onApprovalRequest?.({
            approvalId: p.approvalId,
            action: String(p.action || 'action'),
            description: String(p.description || ''),
            riskLevel: String(p.riskLevel || 'medium'),
            ...(typeof p.expiresAt === 'number' ? { expiresAt: p.expiresAt } : {}),
          });
        }
      } else if (envelope.type === WsEventTypes.AGENT_APPROVAL_RESOLVED) {
        const p = envelope.payload as {
          approvalId?: string;
          decision?: string;
          reason?: string;
        };
        if (p?.approvalId && p.decision) {
          stream?.onApprovalResolved?.({
            approvalId: p.approvalId,
            decision: p.decision,
            ...(p.reason ? { reason: p.reason } : {}),
          });
        }
      } else if (envelope.type === WsEventTypes.AGENT_TOOL_CALL) {
        if (stream) this.handleToolCall(envelope, stream);
      } else if (envelope.type === WsEventTypes.GATEWAY_PONG) {
        if (this.pingSentAt > 0) {
          useGatewayStore.getState().setLatencyMs(Date.now() - this.pingSentAt);
        }
      } else if (envelope.type === WsEventTypes.AGENT_ERROR) {
        if (stream) {
          const listener = stream;
          this.streams.delete(listener.id);
          listener.onError?.((envelope.payload as { error?: unknown })?.error ?? envelope.payload);
        }
        const errPayload = (envelope.payload as { error?: unknown })?.error ?? envelope.payload;
        const userMsg =
          typeof errPayload === 'string'
            ? errPayload
            : payloadStringField(errPayload, 'userMessage') ||
              payloadStringField(errPayload, 'message') ||
              '本轮请求未完成，请稍后重试。';
        toast.error(userMsg);
      }
      this.dispatchToSubscribers(envelope);
    } catch {
      // 忽略畸形帧
    }
  }

  private handleToolCall(envelope: WsEnvelope, stream: ActiveStream): void {
    const p = envelope.payload as {
      clientCommand?: boolean;
      callId?: string;
      toolName?: string;
      args?: Record<string, unknown>;
      arguments?: Record<string, unknown>;
    };
    const toolName = p?.toolName;
    const args = p?.args ?? p?.arguments ?? {};
    if (toolName) {
      const toolInfo: {
        toolName: string;
        callId?: string;
        arguments?: Record<string, unknown>;
      } = { toolName };
      if (p.callId) toolInfo.callId = p.callId;
      if (Object.keys(args).length) toolInfo.arguments = args;
      stream?.onToolCall?.(toolInfo);
    }

    // ACP tool activity is informational. Only a validated gateway command may mutate the UI.
    if (!p.clientCommand || !p.callId || envelope.sessionId !== this.sessionId) return;
    let executed = false;
    try {
      const session = useStudySessionStore.getState();
      if (toolName === 'ui.navigate') {
        session.applyUiNavigate(String(args.target ?? ''), Boolean(args.openTutor));
        toast.success(`已切换到 ${String(args.target ?? '工作台')}`);
        executed = true;
      } else if (toolName === 'ui.present') {
        const questions = Array.isArray(args.questions)
          ? (args.questions as GeneratedQuestion[])
          : [];
        if (questions.length > 0) {
          session.presentQuiz({
            surface: (args.surface as 'quiz') || 'quiz',
            layout: args.layout as 'SINGLE_COLUMN' | undefined,
            collectionId: args.collectionId as string | undefined,
            questions,
            stepIndex: typeof args.stepIndex === 'number' ? args.stepIndex : 0,
            passageId: args.passageId as string | undefined,
          });
          toast.success(`已推送 ${questions.length} 道练习到工作台`);
          executed = true;
        }
      }
    } catch {
      executed = false;
    }
    this.sendEnvelope(WsEventTypes.CLIENT_TOOL_RESULT, {
      callId: p.callId,
      toolName,
      ok: executed,
    });
  }
}

/** 全应用共享的 Gateway 连接实例 */
export const gatewayClient = new GatewayClient();
