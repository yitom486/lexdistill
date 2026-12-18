import { type WsEnvelope, WsEventTypes } from '@lexdistill/protocol';
import { ok, err, type Result, BusinessError, generateId, isOk } from '@lexdistill/shared';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
import type { GatewayServer } from '../gateway-runtime.js';
import type { AgentLane } from '../session/session-manager.js';
import { streamAgent } from './agent-stream.js';
import { buildTurnExecutionSummary } from '../turn-summary-builder.js';

export async function handleQueueStart(
  server: GatewayServer,
  envelope: WsEnvelope,
  emit?: (env: WsEnvelope) => void
): Promise<Result<WsEnvelope, BusinessError>> {
  const payload = (envelope.payload ?? {}) as {
    queuedSubmissionId?: string;
    approvalPolicy?: string;
    lane?: string;
  };
  const lane: AgentLane =
    payload.lane === 'learning' || payload.lane === 'coach'
      ? payload.lane
      : server.activeTurns.lane(envelope.sessionId) ?? 'coach';
  const agentSession = server.sessionManager.getAgentSession(envelope.sessionId, lane);
  if (!agentSession?.threadId) {
    return err(
      new BusinessError(
        'E_SESSION_NOT_FOUND',
        '当前没有可启动队列的 Agent 会话。',
        'VALIDATION'
      )
    );
  }

  const threadId = agentSession.threadId;
  const run = () => server.activeTurns.run(envelope, lane, emit, async (turn, emit) => {
    // P3-C：队列回合起始时间
    const turnStartedAt = Date.now();

    if (emit) {
      emit({
        version: '1.0',
        id: generateId('turn'),
        sessionId: envelope.sessionId,
        type: WsEventTypes.AGENT_TURN_START,
        payload: { source: 'agent', fromQueue: true },
        timestamp: Date.now(),
      });
    }

    let reply = '';
    let replySource: 'agent' | 'local' = 'agent';
    let streamed = false;
    // P3-C：队列失败时保留结构化业务错误
    let queueFailureError: BusinessError | undefined;
    // 网关侧台账队列：取下一条走标准 send（同一事件映射）。
    // 取数在 try 内：空队列抛 E_QUEUE_EMPTY，经外层统一收口为失败回执，不炸 WS。
    let queuedMessage: string | null = null;

    try {
      turn.check();
      if (agentSession instanceof AcpAgentSession && typeof payload.approvalPolicy === 'string') {
        const approval = await agentSession.configureApproval(payload.approvalPolicy);
        if (!approval.ok) throw approval.error;
        turn.check();
      }
      const next = server.acpLedger.queueConsume(threadId, payload.queuedSubmissionId);
      if (!next) {
        throw new BusinessError(
          'E_QUEUE_EMPTY',
          'ACP 队列为空（可能已被消费或会话尚未入台账，先发一条消息再排队）。',
          'VALIDATION'
        );
      }
      queuedMessage = next.message;
      const output = await streamAgent(server, turn, envelope.sessionId, agentSession, { message: next.message }, emit);
      if (!output.ok) throw output.error;
      streamed = true;
      reply = output.value;
    } catch (error) {
      // 同步抛错（含 ACP 空队列）收口为失败回执，不炸 WS。
      streamed = false;
      const biz = error instanceof BusinessError
        ? error
        : new BusinessError('E_QUEUE_START', '队列请求失败。', 'AGENT_RUNTIME');
      reply = biz.userMessage || biz.message || '队列启动失败';
      replySource = 'local';
      queueFailureError = biz;
    }
    turn.check();
    turn.sealed = true;
    let queueRemaining = 0;
    // ACP 队消费回合入台账（与普通回合同一 transcript）。
    if (queuedMessage && threadId && reply && !queueFailureError) {
      server.acpLedger.recordTurn(threadId, { user: queuedMessage, agent: reply, source: replySource });
    }
    if (threadId) {
      const queued = await server.listAgentQueue({ sessionId: threadId, limit: 20 });
      if (isOk(queued)) queueRemaining = queued.value.items.length;
    }
    // P3-C：统一执行摘要（队列回合）
    const queueStatus: 'COMPLETED' | 'FAILED' = streamed
        ? 'COMPLETED'
        : 'FAILED';
    const queueSummary = buildTurnExecutionSummary({
      status: queueStatus,
      startedAt: turnStartedAt,
      source: replySource === 'agent' ? 'agent' : 'local',
      outcome: streamed ? 'streamed' : queueFailureError ? 'fallback' : 'not_requested',
      failureError: queueFailureError ?? null,
      failureCategory: 'QUEUE',
      queueRemaining,
      lane,
      threadId,
      fromQueue: true,
      failureMessage: queueFailureError?.userMessage,
    });

    const completedEnvelope: WsEnvelope = {
      version: '1.0',
      id: generateId('done'),
      sessionId: envelope.sessionId,
      type: WsEventTypes.AGENT_TURN_COMPLETED,
      payload: {
        finalOutput: reply,
        // P3-C 结构化执行摘要（含 status/source/outcome/failure/elapsedMs/queueRemaining/lane/threadId/fromQueue/model）
        ...queueSummary,
        // ACP 上下文用量（同普通回合；配额类无 ACP 对应物）。
        ...(agentSession instanceof AcpAgentSession && agentSession.getLastUsage()
          ? { contextUsage: agentSession.getLastUsage() }
          : {}),
        // 旧字段兼容保留
        fromQueue: true,
      },
      timestamp: Date.now(),
    };
    return ok(completedEnvelope);
  });
  return server.sessionToolBridge.traceTurn(envelope.sessionId + ':' + lane, run);
}
