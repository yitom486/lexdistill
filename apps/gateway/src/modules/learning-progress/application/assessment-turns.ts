import { BusinessError } from '@lexdistill/shared';

interface OwnedTurn {
  controller: AbortController;
  done: Promise<void>;
}

/** One owner per request. An HTTP disconnect and explicit cancellation share the same signal. */
export class AssessmentTurns {
  private readonly active = new Map<string, OwnedTurn>();
  private closing = false;

  async run<T>(id: string, remote: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.closing || remote.aborted) throw new BusinessError('E_TEXT_CANCELLED', '请求已取消。', 'AGENT_RUNTIME');
    if (this.active.has(id)) throw new BusinessError('E_REQUEST_ACTIVE', '本次请求正在处理中，请勿重发。', 'VALIDATION');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    remote.addEventListener('abort', cancel, { once: true });
    const work = Promise.resolve().then(() => run(controller.signal));
    const done = work.then(() => {}, e => {
      if (e instanceof BusinessError && ['E_TEXT_STOP_UNCONFIRMED','E_TEXT_CLEANUP'].includes(e.code)) throw e;
    });
    // The request awaits work directly. Also observe cleanup failures when nobody is cancelling.
    void done.catch(() => undefined);
    this.active.set(id, { controller, done });
    try { return await work; }
    finally {
      remote.removeEventListener('abort', cancel);
      this.active.delete(id);
    }
  }

  async cancel(id: string) {
    const turn = this.active.get(id);
    if (!turn) return;
    turn.controller.abort();
    // The durable receipt reports cancelled vs unconfirmed to the caller.
    await turn.done.catch(() => undefined);
  }

  async shutdown() {
    this.closing = true;
    const active = [...this.active.values()];
    active.forEach(t => t.controller.abort());
    const results = await Promise.allSettled(active.map(t => t.done));
    if (results.some(r => r.status === 'rejected')) throw new Error('未确认所有学习模型会话都已释放。');
  }
}
