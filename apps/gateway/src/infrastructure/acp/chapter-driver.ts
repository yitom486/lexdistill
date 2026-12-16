import { AcpAdapter } from '@lexdistill/agent-runtime';
import type { AcpClient, AcpSessionHandle } from '@yitom/acp-client';
import type {
  AgentPoolActivityEvent, AgentPoolAskResult, AgentPoolDriver, AgentPoolLease,
} from '@lexdistill/agent-runtime';
import { BusinessError } from '@lexdistill/shared';
import { resolveAgentRuntimeId } from '../../runtime/router/runtime-catalog.js';
import { nativeMcpCallbacks } from './native-mcp.js';
import { createRuntimeClient, sessionConfig } from './client.js';

interface ChapterConfig {
  cwd: string;
  runtimeId?: string;
  model?: string;
  effort?: string;
  poolSize: number;
  mcpServersForWorker(index: number): { name: string; tools: object }[];
}

interface Worker {
  handle: AcpSessionHandle;
  trusted: { serverName: string; tools: string[] }[];
  started?: boolean;
  activity?: AgentPoolActivityEvent | undefined;
  pending?: Promise<AgentPoolAskResult> | undefined;
  cancellation?: Promise<boolean> | undefined;
}

function failure(code: string, message: string) {
  return new BusinessError(code, message, 'AGENT_RUNTIME');
}

/** The chapter scheduler owns concurrency. One SDK connection holds one session per lease. */
export class AcpChapterDriver implements AgentPoolDriver {
  private next = 0;
  private readonly workers = new Map<AgentPoolLease, Worker>();
  private readonly errors = new Set<string>();
  private closing?: ReturnType<AgentPoolDriver['close']>;

  private constructor(private readonly config: ChapterConfig, private readonly client: AcpClient) {}

  static async open(config: ChapterConfig, factory = createRuntimeClient): Promise<AcpChapterDriver> {
    const runtime = resolveAgentRuntimeId(config.runtimeId);
    let owner: AcpChapterDriver | undefined;
    const client = await factory(runtime, config.cwd, nativeMcpCallbacks(runtime, (session, server, tool) =>
      owner?.allowsTool(session, server, tool) ?? false));
    try {
      const connected = await client.connect();
      if (!connected.ok) throw failure('E_ACP_CONNECT', '教材提炼运行时连接失败。');
      owner = new AcpChapterDriver(config, client);
      return owner;
    } catch (cause) {
      await client.disconnect('chapter connect failed');
      throw cause;
    }
  }

  private allowsTool(session: string, server: string, tool: string): boolean {
    if (this.closing) return false;
    for (const worker of this.workers.values()) {
      if (worker.handle.sessionId !== session) continue;
      return !!worker.pending && !worker.cancellation &&
        worker.trusted.some(rule => rule.serverName === server && rule.tools.includes(tool));
    }
    return false;
  }

  async acquire(): Promise<AgentPoolLease> {
    if (this.closing || this.next >= this.config.poolSize) {
      throw failure('E_AGENTPOOL_LEASE', '没有可用的教材会话。');
    }
    const lease = { agentIndex: this.next++ };
    const mcpServers = this.config.mcpServersForWorker(lease.agentIndex);
    if (!mcpServers.length) throw failure('E_MCP_MISSING', '缺少本章工具端点。');
    const trusted = mcpServers.map(server => ({ serverName: server.name, tools: Object.keys(server.tools) }));
    const opened = await this.client.createSession({
      mcpServers, codeMode: 'off',
      trustedMcpTools: trusted,
    });
    if (!opened.ok) throw failure('E_ACP_SESSION', '教材提炼会话建立失败。');
    const handle = opened.value;
    this.workers.set(lease, { handle, trusted });
    try {
      if (handle.openReport.mcpStatus === 'not_accepted') {
        throw failure('E_MCP_REJECTED', '运行时未接受教材工具。');
      }
      await AcpAdapter.configureSession(handle, this.config, sessionConfig);
      if (this.closing) throw failure('E_ACP_SHUTDOWN', '教材任务已结束。');
      return lease;
    } catch (cause) {
      await this.finish(lease);
      throw cause;
    }
  }

  private worker(lease: AgentPoolLease): Worker {
    const worker = this.workers.get(lease);
    if (!worker) throw failure('E_AGENTPOOL_LEASE', '教材会话已失效。');
    return worker;
  }

  async ask(lease: AgentPoolLease, prompt: string): Promise<AgentPoolAskResult> {
    const worker = this.worker(lease);
    if (this.closing || worker.pending) throw failure('E_ACP_BUSY', '当前会话不可发送新请求。');
    worker.activity = undefined;
    worker.cancellation = undefined;
    worker.pending = this.send(worker, prompt);
    try {
      return await worker.pending;
    } finally {
      worker.pending = undefined;
    }
  }

  private async send(worker: Worker, prompt: string): Promise<AgentPoolAskResult> {
    const turnId = crypto.randomUUID();
    let text = '';
    worker.started = false;
    const unsubscribe = worker.handle.subscribe(event => {
      if (!('isReplay' in event && event.isReplay) && (event.type === 'message_delta' || event.type === 'tool_call')) {
        if (event.type === 'message_delta' && event.role === 'agent') text += event.text ?? '';
        worker.activity = { kind: worker.started ? 'activity' : 'turn_started', turnId, atMs: Date.now() };
      }
    });
    try {
      const result = await worker.handle.prompt(prompt, { idleTimeoutMs: 3_600_000, maxDurationMs: 3_600_000 });
      if (!result.ok) throw failure('E_ACP_PROMPT', '模型请求失败，未自动重发。');
      const value = result.value as { stopReason?: unknown; text?: unknown } | null;
      const stopReason = typeof value?.stopReason === 'string' ? value.stopReason : 'unknown';
      if (worker.cancellation && (!await worker.cancellation || stopReason !== 'cancelled')) {
        throw failure('E_ACP_CANCEL_UNCONFIRMED', '引擎未确认停止本章。');
      }
      return { text: typeof value?.text === 'string' ? value.text : text, stopReason };
    } finally {
      unsubscribe();
    }
  }

  drainEvents(lease: AgentPoolLease): AgentPoolActivityEvent[] {
    const worker = this.worker(lease);
    const event = worker.activity;
    worker.activity = undefined;
    if (event) worker.started = true;
    return event ? [event] : [];
  }

  cancel(lease: AgentPoolLease): void {
    const worker = this.worker(lease);
    if (!worker.pending) return;
    worker.cancellation ??= worker.handle.cancel().then(receipt => receipt.ok, () => false);
  }

  private async wait(action: () => Promise<void>, stage: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([action(), new Promise<never>((_, reject) => {
        timer = setTimeout(reject, 5000);
      })]);
    } catch {
      this.errors.add(stage);
    } finally {
      clearTimeout(timer);
    }
  }

  async finish(lease: AgentPoolLease): Promise<void> {
    const worker = this.workers.get(lease);
    if (!worker) return;
    if (worker.pending) this.cancel(lease);
    this.workers.delete(lease);
    if (worker.pending) await this.wait(async () => { await worker.pending; }, 'cancel');
    await this.wait(async () => {
      let released = await worker.handle.delete();
      if (!released.ok && released.error.code === 'ACP_UNSUPPORTED') released = await worker.handle.close();
      if (!released.ok) this.errors.add('session');
    }, 'session');
  }

  status() {
    return { active: this.workers.size, queued: 0, closed: !!this.closing };
  }

  close() {
    return this.closing ??= Promise.resolve().then(async () => {
      await Promise.all([...this.workers.keys()].map(lease => this.finish(lease)));
      await this.wait(() => this.client.disconnect('textbook finished'), 'disconnect');
      return { closeErrors: [...this.errors], panickedWorkers: 0 };
    });
  }
}
