import { AcpAgentSession, type AgentInput, type AgentSession } from '@lexdistill/agent-runtime';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { BusinessError, err, generateId, ok, type Result } from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import type { ActiveTurn } from '../session/active-turns.js';

/** Both queued and interactive prompts use the same owner, event mapping and failure path. */
export async function streamAgent(
  server: GatewayServer, turn: ActiveTurn, sessionId: string, session: AgentSession,
  input: AgentInput, emit?: (event: WsEnvelope) => void,
): Promise<Result<string, BusinessError>> {
  const publish = (type: WsEnvelope['type'], payload: Record<string, unknown>) => {
    emit?.({
      version: '1.0', id: generateId('event'), sessionId, type, timestamp: Date.now(),
      payload: { ...payload, lane: turn.lane },
    });
  };
  turn.check();
  turn.session = session;
  turn.sending = true;
  server.telemetry.addActiveEvent('model.request');
  const unbind = server.turnActions.bind(session.sessionId, sessionId, async (name, args, signal) => {
    if (!(session instanceof AcpAgentSession) || turn.stopping || turn.sealed) return false;
    const preview = JSON.stringify(args).slice(0, 320);
    const decision = await session.requestPermission({
      allowOptionId: 'allow_once', signal, mcpToolName: name,
      toolCall: { title: `${name} ${preview}` },
      nonAutoApprovable: name === 'flashcards.apkg_analyze' || name === 'flashcards.anki_push',
    });
    return decision.outcome === 'selected' && decision.optionId === 'allow_once';
  }, command => publish(WsEventTypes.AGENT_TOOL_CALL, { ...command, clientCommand: true }));
  void turn.requested.promise.then(unbind);
  let text = '';
  let error: BusinessError | undefined;
  try {
    for await (const event of session.send(input)) {
      turn.check();
      switch (event.type) {
        case 'TEXT_DELTA':
          if (!text) server.telemetry.addActiveEvent('model.first_output');
          text += event.delta;
          publish(WsEventTypes.AGENT_TEXT_DELTA, { delta: event.delta, textDelta: event.delta, source: 'agent' });
          break;
        case 'REASONING_DELTA':
          publish(WsEventTypes.AGENT_REASONING_DELTA, { delta: event.delta });
          break;
        case 'TOOL_CALL_REQUESTED':
          publish(WsEventTypes.AGENT_TOOL_CALL, {
            callId: event.callId, toolName: event.toolName, arguments: event.input, args: event.input,
          });
          break;
        case 'APPROVAL_REQUESTED':
          publish(WsEventTypes.AGENT_APPROVAL_REQUEST, {
            approvalId: event.approvalId, action: event.action, description: event.description,
            riskLevel: event.riskLevel, expiresAt: event.expiresAt,
          });
          break;
        case 'APPROVAL_RESOLVED':
          publish(WsEventTypes.AGENT_APPROVAL_RESOLVED, {
            approvalId: event.approvalId, decision: event.decision, reason: event.reason,
          });
          break;
        case 'COMPLETED':
          if (text || event.finalOutput) return ok(text || String(event.finalOutput));
          error = new BusinessError('E_AGENT_EMPTY', '模型未返回有效回复。', 'AGENT_RUNTIME');
          break;
        case 'ERROR':
          error = event.error;
          break;
      }
      if (error) break;
    }
  } catch (cause) {
    if (cause instanceof BusinessError) error = cause;
  } finally {
    unbind();
    if (!turn.stopping) turn.sending = false;
  }
  turn.check();
  server.sessionManager.detachAgentSession(sessionId, turn.lane);
  const closed = await session.close();
  if (!closed.ok) return err(closed.error);
  return err(error ?? new BusinessError('E_AGENT_STREAM', '模型回复意外中断。', 'AGENT_RUNTIME'));
}
