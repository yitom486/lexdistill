import { type WsEnvelope, WsEventTypes } from '@lexdistill/protocol';
import { ok, err, type Result, BusinessError, generateId, isOk } from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import { z } from 'zod';

const approvalResponse = z.object({
  approvalId: z.string().trim().min(1).max(255),
  lane: z.enum(['learning','coach']).optional(),
  turnId: z.string().min(1).max(255).optional(),
  approved: z.boolean().optional(),
  decision: z.enum(['accept','acceptForSession','decline','cancel']).optional(),
});
function approvalGranted(decision: boolean | string) {
  return decision === true || decision === 'accept' || decision === 'acceptForSession';
}

export async function handleApprovalRespond(
  server: GatewayServer,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const parsed = approvalResponse.safeParse(envelope.payload);
  if (!parsed.success) return err(new BusinessError('E_INVALID_INPUT', '审批请求缺少有效的决策或通道。', 'VALIDATION'));
  const { approvalId, approved, lane: requested, turnId } = parsed.data;
  const decision = parsed.data.decision ?? approved;
  if (decision === undefined || (approved !== undefined && approvalGranted(decision) !== approved)
    || (turnId !== undefined && envelope.turnId !== undefined && envelope.turnId !== turnId)) {
    return err(new BusinessError('E_INVALID_INPUT', '审批决策或回合不一致。', 'VALIDATION'));
  }
  const lane = requested ?? server.activeTurns.lane(envelope.sessionId);
  const agentSession = lane && server.activeTurns.approvalTarget(envelope.sessionId, lane, turnId ?? envelope.turnId);
  if (!agentSession) {
    return err(new BusinessError('E_SESSION_NOT_FOUND', '没有匹配的活动审批回合。', 'VALIDATION'));
  }
  const res = await agentSession.submitApproval(approvalId, decision);
  if (!isOk(res)) return err(res.error);
  return ok({
    version: '1.0',
    id: generateId('appr_ack'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: {
      status: 'APPROVAL_ACK',
      approvalId,
      lane,
      decision:
        typeof decision === 'string'
          ? decision
          : decision
            ? 'accept'
            : 'decline',
      approved: approvalGranted(decision),
    },
    timestamp: Date.now(),
  });
}

export async function handleTurnInterrupt(
  server: GatewayServer,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const { lane, turnId } = (envelope.payload ?? {}) as { lane?: unknown; turnId?: unknown };
  const target = lane === undefined ? server.activeTurns.lane(envelope.sessionId) : lane;
  const result = await server.activeTurns.interrupt(envelope.sessionId, target, turnId ?? envelope.turnId);
  if (!result.ok) return err(result.error);
  return ok({
    version: '1.0',
    id: generateId('msg'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: { status: 'INTERRUPT_ACK', lane: target },
    timestamp: Date.now(),
  });
}

export async function handleTurnSteer(
  server: GatewayServer,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const payload = (envelope.payload ?? {}) as {
    input?: string;
    message?: string;
    turnId?: string;
    lane?: string;
  };
  const message = String(payload.input || payload.message || '').trim();
  if (!message) {
    return err(
      new BusinessError('E_INVALID_INPUT', '引导消息不能为空', 'VALIDATION')
    );
  }
  const lane = payload.lane === undefined ? server.activeTurns.lane(envelope.sessionId) : payload.lane;
  const agentSession = lane === 'coach' || lane === 'learning'
    ? server.activeTurns.steerTarget(envelope.sessionId, lane, payload.turnId) : undefined;
  if (!agentSession) {
    return err(
      new BusinessError(
        'E_SESSION_NOT_FOUND',
        '当前没有可引导的 Agent 会话。',
        'VALIDATION'
      )
    );
  }
  const res = await agentSession.steer(message);
  if (!isOk(res)) return err(res.error);
  return ok({
    version: '1.0',
    id: generateId('steer_ack'),
    turnId: envelope.id,
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: { status: 'STEER_ACK', message, lane },
    timestamp: Date.now(),
  });
}

/**
 * 客户端工具执行回执（`client.tool.result`）。
 *
 * 语义：Server 工具结果已由网关内联回填 Agent，无需前端参与；
 * Client 工具（`ui.*`）由前端本地执行后回执确认。
 * 本处理仅做接收确认、永不报错——成功执行的工具绝不能再弹出 error toast。
 */
export async function handleToolResult(
  server: GatewayServer,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const payload = (envelope.payload ?? {}) as {
    callId?: unknown;
    toolName?: unknown;
    ok?: unknown;
  };
  server.turnActions.settle(envelope.sessionId, payload);
  const toolName = typeof payload.toolName === 'string' ? payload.toolName : 'unknown';
  return ok({
    version: '1.0',
    id: generateId('tool_ack'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: {
      status: 'TOOL_RESULT_ACK',
      toolName,
      ...(typeof payload.callId === 'string' ? { callId: payload.callId } : {}),
    },
    timestamp: Date.now(),
  });
}
