import { type WsEnvelope, WsEventTypes } from '@lexdistill/protocol';
import { err, type Result, BusinessError, generateId } from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import { z } from 'zod';
import { streamAgent } from './agent-stream.js';
import { approvalOption, configureTurnApproval, finishAgentTurn, runAgentTurn } from './agent-turn.js';

const queueRequest = z.object({
  lane: z.literal('coach').optional(),
  threadId: z.string().min(1).max(512).optional(),
  queuedSubmissionId: z.string().min(1).max(255).optional(),
  approvalPolicy: z.string().max(64).optional(),
});

export async function handleQueueStart(
  server: GatewayServer,
  envelope: WsEnvelope,
  emit?: (env: WsEnvelope) => void
): Promise<Result<WsEnvelope, BusinessError>> {
  const parsed = queueRequest.safeParse(envelope.payload);
  if (!parsed.success) {
    return err(new BusinessError('E_INVALID_INPUT', '队列请求无效，请刷新对话。', 'VALIDATION'));
  }
  const payload = parsed.data;
  const lane = 'coach';
  const agentSession = server.sessionManager.getAgentSession(envelope.sessionId, lane);
  if (!agentSession?.threadId) {
    return err(new BusinessError('E_SESSION_NOT_FOUND', '当前没有可启动队列的 Agent 会话。', 'VALIDATION'));
  }

  const threadId = agentSession.threadId;
  return runAgentTurn(server, envelope, lane, emit, async (turn, emit) => {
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

    const unavailable = () =>
      new BusinessError('E_QUEUE_EMPTY', '排队消息已被消费或移除，请刷新队列。', 'VALIDATION');
    let message: string | undefined;
    let reply: string;
    let error: BusinessError | undefined;
    try {
      // A stale request must not change permissions or take the new queue head.
      const native = server.nativeAgent;
      const session = server.sessionManager.getSession(envelope.sessionId);
      if (!session.ok || (payload.threadId !== undefined && payload.threadId !== threadId) ||
          (native && (!payload.threadId || !native.owns(threadId, session.value.userId)))) throw unavailable();
      const owner = session.value;
      const profile = native && await native.profile();
      if (profile && !profile.ok) throw profile.error;
      const current = () => server.sessionManager.getAgentSession(envelope.sessionId, lane) === agentSession &&
        server.acpLedger.isCoachSession(threadId, owner.userId, profile?.value.targetLanguage ?? owner.targetLanguage);
      turn.check();
      if (!current()) throw unavailable();
      const decision = native && (await native.select(threadId, payload.queuedSubmissionId));
      turn.check();
      if (decision && !decision.ok) throw decision.error;
      const selected = decision
        ? decision.value
        : server.acpLedger.queuePeek(threadId, payload.queuedSubmissionId);
      if (!selected || !current()) throw unavailable();
      if (native && profile) {
        const active = await native.checkTrack(profile.value.targetLanguage);
        if (!active.ok) throw active.error;
        turn.check();
      }
      await configureTurnApproval(turn, agentSession, approvalOption(payload.approvalPolicy));
      turn.check();
      if (!current()) throw unavailable();
      if (!server.acpLedger.queueRemove(threadId, selected.id)) throw unavailable();
      message = selected.message;
      const output = await streamAgent(server, turn, envelope.sessionId, agentSession, { message }, emit);
      if (!output.ok) throw output.error;
      reply = output.value;
    } catch (cause) {
      error =
        cause instanceof BusinessError
          ? cause
          : new BusinessError('E_QUEUE_START', '队列请求失败。', 'AGENT_RUNTIME');
      reply = error.userMessage || error.message;
    }
    return finishAgentTurn(server, turn, envelope, {
      startedAt: turnStartedAt,
      threadId,
      user: message,
      reply,
      streamed: !error,
      error,
      failureMessage: error?.userMessage,
    });
  });
}
