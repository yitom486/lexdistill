import type { ToolDefinition } from '@lexdistill/tool-core';
import { BusinessError, err, type Result } from '@lexdistill/shared';

type Approve = (name: string, args: unknown, signal: AbortSignal) => Promise<boolean>;
type Publish = (command: { callId: string; toolName: string; args: unknown }) => void;
type Turn = { owner: string; approve: Approve; publish: Publish; controller: AbortController };
type Outcome = Result<unknown, BusinessError>;
const denied = (message: string) => err(new BusinessError('E_TOOL_ACTION', message, 'AGENT_RUNTIME'));

/** A long-lived MCP endpoint can only dispatch actions during a live prompt. */
export class TurnActions {
  private readonly turns = new Map<string, Turn>();
  private readonly pending = new Map<string, { owner: string; name: string; finish: (ok: boolean) => void }>();

  constructor(private readonly receiptMs = 10_000) {}

  bind(id: string, owner: string, approve: Approve, publish: Publish) {
    const turn = { owner, approve, publish, controller: new AbortController() };
    this.turns.get(id)?.controller.abort();
    this.turns.set(id, turn);
    return () => {
      if (this.turns.get(id) === turn) this.turns.delete(id);
      turn.controller.abort();
    };
  }

  settle(owner: string, receipt: { callId?: unknown; toolName?: unknown; ok?: unknown }) {
    const pending = typeof receipt.callId === 'string' && this.pending.get(receipt.callId);
    if (!pending || pending.owner !== owner || pending.name !== receipt.toolName || typeof receipt.ok !== 'boolean') return false;
    pending.finish(receipt.ok);
    return true;
  }

  async run(id: string, tool: ToolDefinition, args: unknown, revoked: AbortSignal, execute: (signal: AbortSignal) => Promise<Outcome>): Promise<Outcome> {
    const turn = this.turns.get(id);
    if (!turn || revoked.aborted) return denied('当前学习回合已结束。');
    const signal = AbortSignal.any([turn.controller.signal, revoked]);
    if (!await turn.approve(tool.name, args, signal) || signal.aborted) return denied('操作未获授权或已取消。');
    const result = await execute(signal);
    if (!result.ok || tool.location !== 'CLIENT') return result;
    if (signal.aborted) return denied('界面操作已取消。');

    const confirmed = await new Promise<boolean>(resolve => {
      const callId = crypto.randomUUID();
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(callId);
        resolve(ok);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, this.receiptMs);
      this.pending.set(callId, { owner: turn.owner, name: tool.name, finish });
      signal.addEventListener('abort', cancel, { once: true });
      try { turn.publish({ callId, toolName: tool.name, args: result.value }); }
      catch { cancel(); }
    });
    return confirmed ? result : denied('未收到界面执行成功的回执。');
  }
}
