import { AcpAgentSession, type AgentSession } from '@lexdistill/agent-runtime';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { generateId, ok, type BusinessError } from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import type { ActiveTurn, ActiveTurns } from '../session/active-turns.js';
import { buildTurnExecutionSummary } from '../turn-summary-builder.js';

export function runAgentTurn(
  server: GatewayServer, ...args: Parameters<ActiveTurns['run']>
) {
  const [request, lane] = args;
  return server.sessionToolBridge.traceTurn(request.sessionId + ':' + lane, () => server.activeTurns.run(...args));
}

export function approvalOption(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export async function configureTurnApproval(turn: ActiveTurn, session: AgentSession, policy?: string) {
  turn.check();
  if (session instanceof AcpAgentSession && policy) {
    const result = await session.configureApproval(policy);
    if (!result.ok) throw result.error;
    turn.check();
  }
}

interface TurnReport {
  startedAt: number;
  threadId: string | undefined;
  user: string | undefined;
  reply: string;
  streamed: boolean;
  error: BusinessError | undefined;
  failureMessage?: string | undefined;
  model?: string | undefined;
  runtimeId?: string | undefined;
  toolWarnings?: string[];
  applyIdentity?: boolean;
}

/** Seal, persist and report once. Interrupts are owned by ActiveTurns. */
export function finishAgentTurn(server: GatewayServer, turn: ActiveTurn, request: WsEnvelope, report: TurnReport) {
  turn.check();
  turn.sealed = true;
  const { threadId, user, reply, streamed, error, startedAt, model, failureMessage } = report;
  const fromQueue = request.type === WsEventTypes.CLIENT_QUEUE_START;
  const source = streamed ? 'agent' : 'local';
  if (streamed && threadId && user !== undefined && reply && !error) {
    server.acpLedger.recordTurn(threadId, { user, agent: reply, source }, { applyIdentity: report.applyIdentity === true });
  }
  const contextUsage = turn.session instanceof AcpAgentSession ? turn.session.getLastUsage() : undefined;
  const summary = buildTurnExecutionSummary({
    status: streamed ? 'COMPLETED' : 'FAILED', startedAt, source,
    outcome: streamed ? 'streamed' : (failureMessage || fromQueue) ? 'fallback' : 'not_requested',
    failureError: error, failureMessage, lane: turn.lane, threadId, model, fromQueue,
    failureCategory: fromQueue ? 'QUEUE' : undefined,
    queueRemaining: threadId && turn.lane === 'coach' ? server.acpLedger.queueCount(threadId) : 0,
  });
  return ok<WsEnvelope>({
    version: '1.0', id: generateId('done'), sessionId: request.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED, timestamp: Date.now(),
    payload: {
      finalOutput: reply, ...summary,
      ...(contextUsage ? { contextUsage } : {}),
      ...(report.toolWarnings?.length ? { toolWarnings: report.toolWarnings } : {}),
      ...(!fromQueue ? { adapter: 'acp' } : {}),
      ...(report.runtimeId ? { runtimeId: report.runtimeId } : {}),
    },
  });
}
