import { RECEIPT_RECOVERY_MS, RecoveredTurnSchema } from '@lexdistill/protocol';
import type { StreamTurnOptions } from './gateway-client.js';

type Listener = Pick<StreamTurnOptions, 'onComplete'> & {
  onError?: StreamTurnOptions['onError'];
  id: string;
  lane: 'coach' | 'learning';
};

export function unknownResult(listener: Listener) {
  try {
    listener.onError?.(new Error('连接中断，无法确认请求结果。请先核对会话记录。'));
  } catch {
    // One detached observer must not prevent the other lane from settling.
  }
}

/** Hold only terminal callbacks across transport loss. Never replay input or
 * bind approvals and control commands to the replacement socket. */
export class TurnRecovery {
  private pending?: {
    token: string;
    sessionId: string;
    listeners: Listener[];
    timer: ReturnType<typeof setTimeout>;
  } | undefined;

  hold(token: string, sessionId: string, streams: Listener[]) {
    this.settle([]);
    this.pending = {
      token, sessionId,
      listeners: streams.map(({ id, lane, onComplete, onError }) => ({ id, lane, onComplete, onError })),
      timer: setTimeout(() => this.settle([]), RECEIPT_RECOVERY_MS),
    };
  }

  request() {
    if (!this.pending) return;
    const { token, sessionId, listeners } = this.pending;
    return { token, sessionId, turns: listeners.map(({ id, lane }) => ({ turnId: id, lane })) };
  }

  settle(raw: unknown) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    const receipts = RecoveredTurnSchema.array().max(2).safeParse(raw);
    for (const listener of pending.listeners) {
      const matches = receipts.success ? receipts.data.filter(r =>
        r.sessionId === pending.sessionId && r.turnId === listener.id && r.payload.lane === listener.lane) : [];
      const receipt = matches.length === 1 && matches[0];
      if (!receipt) {
        unknownResult(listener);
        continue;
      }
      try {
        // A new socket does not own the previous live thread. Pending queue
        // items remain in the ledger until the learner resumes the thread.
        listener.onComplete({ ...receipt.payload, recovered: true });
      } catch {
        // A terminal callback is consumed exactly once.
      }
    }
  }
}
