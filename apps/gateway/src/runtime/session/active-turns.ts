import { trace } from '@opentelemetry/api';
import type { AgentSession } from '@lexdistill/agent-runtime';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { BusinessError, err, generateId, ok, type Result } from '@lexdistill/shared';
import { buildTurnExecutionSummary } from '../turn-summary-builder.js';
import type { AgentLane, SessionManager } from './session-manager.js';

type Receipt = Result<void, BusinessError>;
type Response = Result<WsEnvelope, BusinessError>;
export interface TurnLimits { interruptMs?: number; cleanupMs?: number; totalMs?: number }

function failure(code: string, message: string) {
  return new BusinessError(code, message, 'AGENT_RUNTIME');
}

async function bounded(work: () => Promise<Receipt>, ms: number, timeout: BusinessError): Promise<Receipt> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<Receipt>(resolve => { timer = setTimeout(() => resolve(err(timeout)), ms); }),
    ]);
  } catch {
    return err(timeout.code === 'E_INTERRUPT_TIMEOUT'
      ? failure('E_INTERRUPT_FAILED', '引擎未确认停止。')
      : failure('E_TURN_CLEANUP', '会话释放失败。'));
  } finally {
    clearTimeout(timer);
  }
}

export class ActiveTurn {
  readonly setup = new AbortController();
  readonly finished = Promise.withResolvers<void>();
  readonly requested = Promise.withResolvers<void>();
  readonly receipt = Promise.withResolvers<Receipt>();
  session?: AgentSession;
  sending = false;
  committingControl = false;
  stopping = false;
  sealed = false;
  timedOut = false;

  constructor(readonly id: string, readonly lane: AgentLane) {}

  stop(timeout = false) {
    if (!this.stopping) {
      this.stopping = true;
      this.timedOut = timeout;
      this.requested.resolve();
      this.setup.abort();
    }
    return this.receipt.promise;
  }

  check() {
    if (this.stopping) throw failure('E_TURN_STOPPING', '回合正在停止。');
  }
}

/** A single owner per connection and lane, including setup and teardown. */
export class ActiveTurns {
  private readonly turns = new Map<string, ActiveTurn>();

  constructor(private readonly sessions: SessionManager, private readonly limits: TurnLimits = {}) {}

  lane(id: string): AgentLane | undefined {
    const coach = this.turns.has(id + ':coach');
    const learning = this.turns.has(id + ':learning');
    return coach === learning ? undefined : coach ? 'coach' : 'learning';
  }

  approvalTarget(id: string, lane: AgentLane, turnId: string | undefined) {
    const turn = this.turns.get(id + ':' + lane);
    if (!turn?.sending || turn.stopping || turn.sealed || (turnId !== undefined && turn.id !== turnId)) return;
    const session = this.sessions.getAgentSession(id, lane);
    return session === turn.session ? session : undefined;
  }

  steerTarget(id: string, lane: AgentLane, turnId: unknown) {
    const turn = this.turns.get(id + ':' + lane);
    return turn?.sending && turn.id === turnId && !turn.sealed && !turn.stopping ? turn.session : undefined;
  }

  async interrupt(id: string, lane: unknown, turnId?: unknown): Promise<Receipt> {
    const target = lane === undefined ? this.lane(id) : lane;
    const turn = target === 'coach' || target === 'learning' ? this.turns.get(id + ':' + target) : undefined;
    if (!turn || turn.sealed || turn.committingControl || (turnId !== undefined && turn.id !== turnId)) {
      return err(failure('E_TURN_NOT_ACTIVE', '没有匹配的活动回合，请确认会话和通道。'));
    }
    return turn.stop();
  }

  private readonly closing = new Map<string, Promise<void>>();

  async shutdown() {
    await Promise.all([...this.sessions.ids().map(id => this.disconnect(id)), ...this.closing.values()]);
  }

  disconnect(id: string) {
    const pending = this.closing.get(id);
    if (pending) return pending;
    const close = this.close(id).finally(() => this.closing.delete(id));
    this.closing.set(id, close);
    return close;
  }

  private async close(id: string) {
    await Promise.all((['coach', 'learning'] as const).map(lane => {
      const turn = this.turns.get(id + ':' + lane);
      // An accepted control may already have persisted changes. Do not invent
      // a cancellation receipt or close the engine under that operation.
      if (turn?.committingControl || turn?.sealed) return turn.finished.promise;
      return turn?.stop();
    }));
    const closed = await bounded(async () => {
      await this.sessions.closeSession(id);
      return ok(undefined);
    }, this.limits.cleanupMs ?? 5_000, failure('E_TURN_CLEANUP_TIMEOUT', '等待空闲会话释放超时。'));
    if (!closed.ok) console.warn('[gateway]', closed.error.code);
  }

  async run(
    request: WsEnvelope, lane: AgentLane, emit: ((event: WsEnvelope) => void) | undefined,
    execute: (turn: ActiveTurn, publish: (event: WsEnvelope) => void) => Promise<Response>,
  ): Promise<Response> {
    const { sessionId } = request;
    if (this.closing.has(sessionId)) return err(failure('E_SESSION_CLOSING', '会话正在关闭。'));
    const key = sessionId + ':' + lane;
    if (this.turns.has(key)) return err(failure('E_TURN_BUSY', '此通道还有未结束的回合。'));
    const turn = new ActiveTurn(request.id, lane);
    this.turns.set(key, turn);
    const startedAt = Date.now();
    const deadline = setTimeout(() => { if (!turn.sealed) void turn.stop(true); }, this.limits.totalMs ?? 600_000);
    const publish = (event: WsEnvelope) => {
      if (!turn.stopping && this.turns.get(key) === turn) emit?.({ ...event, turnId: turn.id });
    };
    try {
      const work = execute(turn, publish).catch((cause: unknown) => err(cause instanceof BusinessError
        ? cause : failure('E_TURN_FAILED', '回合执行失败。')));
      const result = await Promise.race([work, turn.requested.promise]);
      if (result && !turn.stopping) {
        turn.sealed = true;
        if (!result.ok && turn.session) await this.release(sessionId, turn);
        if (result.ok) {
          result.value.turnId = turn.id;
          emit?.(result.value);
        }
        return result;
      }

      // A silent stream must not delay the cancel RPC. A late open must never send.
      let receipt: Receipt = ok(undefined);
      if (turn.sending && turn.session) {
        const session = turn.session;
        receipt = await bounded(() => session.interrupt(), this.limits.interruptMs ?? 5_000,
          failure('E_INTERRUPT_TIMEOUT', '等待引擎确认停止超时。'));
      } else {
        receipt = await bounded(async () => {
          const setup = await work;
          if (!setup.ok && setup.error.code !== 'E_TURN_STOPPING') return err(setup.error);
          return ok(undefined);
        },
          this.limits.cleanupMs ?? 5_000, failure('E_TURN_SETUP_TIMEOUT', '等待会话初始化收尾超时。'));
      }
      const span = trace.getActiveSpan();
      span?.addEvent('turn.stop', { confirmed: receipt.ok, timeout: turn.timedOut });
      const closed = await this.release(sessionId, turn);
      span?.addEvent('turn.release', { confirmed: closed.ok });
      if (receipt.ok && !closed.ok) receipt = closed;
      if (turn.timedOut && receipt.ok) receipt = err(failure('E_TURN_TIMEOUT', '回合超过时限，已停止。'));
      turn.receipt.resolve(receipt);
      const response: WsEnvelope = {
        version: '1.0', sessionId, turnId: turn.id, id: generateId('done'), timestamp: Date.now(),
        type: WsEventTypes.AGENT_TURN_COMPLETED,
        payload: {
          finalOutput: '',
          ...buildTurnExecutionSummary({
            startedAt, lane, status: receipt.ok ? 'INTERRUPTED' : 'FAILED',
            fromQueue: request.type === WsEventTypes.CLIENT_QUEUE_START,
            failureError: receipt.ok ? null : receipt.error,
          }),
        },
      };
      emit?.(response);
      return ok(response);
    } finally {
      clearTimeout(deadline);
      this.turns.delete(key);
      turn.finished.resolve();
    }
  }

  private async release(id: string, turn: ActiveTurn): Promise<Receipt> {
    const session = turn.session;
    if (!session) return ok(undefined);
    if (this.sessions.getAgentSession(id, turn.lane) === session) {
      this.sessions.detachAgentSession(id, turn.lane);
    }
    return bounded(() => session.close(), this.limits.cleanupMs ?? 5_000,
      failure('E_TURN_CLEANUP_TIMEOUT', '等待会话和工具释放超时。'));
  }
}
