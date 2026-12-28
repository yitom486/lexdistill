import type { AgentImageAttachment } from './context.js';

/**
 * 厂商无关的批量 Agent 池驱动契约（C3）。
 *
 * 教材这类多章节并发提炼走池 + 租约，不经过 AgentAdapter 的单会话模型。
 * 实现负责连接、连续会话、取消与活动事件；
 * 业务只看到租约、文本问答与可轮询的活动标记。
 */

export interface AgentPoolLease {
  /** 池内 Worker 序号（多 Worker 端点隔离用）。 */
  readonly agentIndex: number;
}

export interface AgentPoolActivityEvent {
  /** turn_started | activity | turn_ended | cancelled（运行侧如实上报）。 */
  readonly kind: string;
  readonly turnId: string | null;
  readonly atMs: number;
}

export interface AgentPoolAskResult {
  readonly text: string;
  readonly stopReason: string;
}

export interface AgentPoolDriver {
  acquire(): Promise<AgentPoolLease>;
  /** Keep the worker slot but retire the previous chapter session before opening the next. */
  renew(lease: AgentPoolLease): Promise<void>;
  /** Prepare an isolated chapter using the complete input, before claiming a paid attempt. */
  prepare?(lease:AgentPoolLease,prompt:string,pages:readonly AgentImageAttachment[]|undefined,signal:AbortSignal):Promise<void>;
  ask(lease: AgentPoolLease, prompt: string, pages?: readonly AgentImageAttachment[]): Promise<AgentPoolAskResult>;
  /** 排空自上次调用后的活动标记；永不阻塞。 */
  drainEvents(lease: AgentPoolLease): AgentPoolActivityEvent[];
  /** 协作取消活动 ask；闲置时无操作。 */
  cancel(lease: AgentPoolLease): void;
  finish(lease: AgentPoolLease): Promise<void>;
  status(): { readonly queued: number; readonly active: number; readonly closed: boolean };
  /**
   * 关闭池并停止活动会话。返回关闭报告；调用方必须检查 closeErrors /
   * panickedWorkers，失败时不得删除仍可能被读取的临时文件。
   */
  close(drain?: boolean): Promise<{ readonly closeErrors: readonly string[]; readonly panickedWorkers: number }>;
}
