import { fitsNativeChapter, openNativeChapter, type NativeChapterSession } from '../turnforge/chapter.js';
import type { HostOptions } from '../turnforge/process.js';
import { AcpAdapter } from '@lexdistill/agent-runtime';
import type { AcpClient, AcpSessionHandle } from '@yitom/acp-client';
import type {
  AgentImageAttachment,
  AgentPoolActivityEvent,
  AgentPoolAskResult,
  AgentPoolDriver,
  AgentPoolLease,
} from '@lexdistill/agent-runtime';
import { BusinessError } from '@lexdistill/shared';
import { resolveAgentRuntimeId } from '../../runtime/router/runtime-catalog.js';
import { nativeMcpCallbacks } from './native-mcp.js';
import { createRuntimeClient, sessionConfig } from './client.js';

type ChapterServers = { name: string; tools: object }[];

export interface ChapterConfig {
  cwd: string;
  runtimeId?: string;
  model?: string;
  effort?: string;
  poolSize: number;
  mcpServersForWorker(index: number, renew: boolean): ChapterServers | Promise<ChapterServers>;
}

interface Worker {
  servers: ChapterServers;
  handle?: AcpSessionHandle | NativeChapterSession;
  opening?: { controller: AbortController; ready: Promise<void> } | undefined;
  native?: boolean;
  trusted: { serverName: string; tools: string[] }[];
  started?: boolean;
  nativeTurn?: string | undefined;
  rateLimited?: boolean;
  activity?: AgentPoolActivityEvent | undefined;
  pending?: Promise<AgentPoolAskResult> | undefined;
  cancellation?: Promise<boolean> | undefined;
}

function failure(code: string, message: string) {
  return new BusinessError(code, message, 'AGENT_RUNTIME');
}

const limited = () =>
  failure('E_ACP_RATE_LIMIT', '运行时限流或额度已用尽，已停止新请求。请核对待确认章节后再继续。');

function quotaError(value: unknown) {
  if (!value || typeof value !== 'object' || !('codexErrorInfo' in value)) return false;
  const info = value.codexErrorInfo;
  return info === 'rateLimitExceeded' || info === 'usageLimitExceeded';
}

/** The scheduler bounds concurrency. Each lease owns its current chapter session. */
export class AcpChapterDriver implements AgentPoolDriver {
  private next = 0;
  private readonly transitions = new Set<Promise<void>>();
  private readonly workers = new Map<AgentPoolLease, Worker>();
  private readonly errors = new Set<string>();
  private closing?: ReturnType<AgentPoolDriver['close']>;

  private sdk?: Promise<AcpClient>;
  private constructor(
    private readonly config: ChapterConfig,
    private readonly factory: typeof createRuntimeClient,
    private readonly owner?: { host?: HostOptions; released: () => void },
  ) {}

  static async open(
    config: ChapterConfig,
    factory = createRuntimeClient,
    owner?: { host?: HostOptions; released: () => void },
  ) {
    const driver = new AcpChapterDriver(config, factory, owner);
    if (!owner?.host) await driver.sdkClient();
    return driver;
  }

  private sdkClient() {
    return (this.sdk ??= this.connect());
  }

  private async connect(): Promise<AcpClient> {
    const runtime = resolveAgentRuntimeId(this.config.runtimeId);
    const callbacks = nativeMcpCallbacks(runtime, (session, server, tool) =>
      this.allowsTool(session, server, tool),
    );
    const notify = callbacks.onNativeNotification;
    if (notify)
      callbacks.onNativeNotification = (event) => {
        notify(event);
        const { sessionId, method, params } = event;
        if (!sessionId || params.threadId !== sessionId) return;
        for (const worker of this.workers.values()) {
          if (worker.native || !worker.pending || worker.handle?.sessionId !== sessionId) continue;
          const turn = params.turn as { id?: unknown } | undefined;
          if (method === 'turn/started' && typeof turn?.id === 'string') worker.nativeTurn = turn.id;
          if (
            method === 'error' &&
            params.willRetry !== true &&
            worker.nativeTurn &&
            params.turnId === worker.nativeTurn &&
            (quotaError(params.error) || quotaError(params))
          )
            worker.rateLimited = true;
        }
      };
    const client = await this.factory(runtime, this.config.cwd, callbacks);
    try {
      const connected = await client.connect();
      if (!connected.ok) throw failure('E_ACP_CONNECT', '教材提炼运行时连接失败。');
      return client;
    } catch (cause) {
      await client.disconnect('chapter connect failed');
      throw cause;
    }
  }

  private allowsTool(session: string, server: string, tool: string, owner?: Worker): boolean {
    if (this.closing) return false;
    for (const worker of this.workers.values()) {
      // Session identifiers can be local to each native CLI connection.
      // The shared SDK connection must never borrow one of their grants.
      if ((worker.native ? worker : undefined) !== owner || worker.handle?.sessionId !== session) continue;
      return (
        !!worker.pending &&
        !worker.cancellation &&
        worker.trusted.some((rule) => rule.serverName === server && rule.tools.includes(tool))
      );
    }
    return false;
  }

  async acquire(): Promise<AgentPoolLease> {
    if (this.closing || this.next >= this.config.poolSize) {
      throw failure('E_AGENTPOOL_LEASE', '没有可用的教材会话。');
    }
    const lease = { agentIndex: this.next++ };
    await this.track(this.openSession(lease, false));
    return lease;
  }

  private track(work: Promise<void>) {
    this.transitions.add(work);
    return work.finally(() => this.transitions.delete(work));
  }

  async renew(lease: AgentPoolLease) {
    const worker = this.worker(lease);
    if (this.closing || worker.pending || worker.opening)
      throw failure('E_ACP_BUSY', '当前会话不可切换章节。');
    await this.track(this.replaceSession(lease));
  }

  private async replaceSession(lease: AgentPoolLease) {
    if (!(await this.release(lease)))
      throw failure('E_ACP_SHUTDOWN', '上一章会话未确认释放，已停止此工作线程。');
    await this.openSession(lease, true);
  }

  private async openSession(lease: AgentPoolLease, renew: boolean) {
    const mcpServers = await this.config.mcpServersForWorker(lease.agentIndex, renew);
    if (this.closing) throw failure('E_ACP_SHUTDOWN', '教材任务已结束。');
    if (!mcpServers.length) throw failure('E_MCP_MISSING', '缺少本章工具端点。');
    const trusted = mcpServers.map((server) => ({
      serverName: server.name,
      tools: Object.keys(server.tools),
    }));
    this.workers.set(lease, { servers: mcpServers, trusted });
    // Desktop knows the encoded size only after the scan is prepared. Open one
    // transport per chapter, before the first request is claimed in storage.
    if (!this.owner?.host) await this.prepare(lease, '', undefined, new AbortController().signal);
  }

  async prepare(
    lease: AgentPoolLease,
    prompt: string,
    pages: readonly AgentImageAttachment[] | undefined,
    signal: AbortSignal,
  ) {
    const worker = this.worker(lease);
    if (this.closing || worker.opening || worker.pending)
      throw failure('E_ACP_BUSY', '当前会话不可切换章节。');
    if (worker.handle) return;
    const setup = new AbortController();
    const stop = AbortSignal.any([signal, setup.signal]);
    const useNative = !!this.owner?.host && fitsNativeChapter(prompt, pages);
    worker.native = useNative;
    const ready = this.start(lease, worker, useNative, stop);
    worker.opening = { controller: setup, ready };
    try {
      await this.track(ready);
    } finally {
      worker.opening = undefined;
    }
  }

  private async start(lease: AgentPoolLease, worker: Worker, useNative: boolean, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      if (this.owner?.host && useNative) {
        worker.handle = await openNativeChapter(
          this.owner.host,
          lease.agentIndex,
          worker.servers,
          this.config,
          signal,
          (session, server, tool) => this.allowsTool(session, server, tool, worker),
        );
      } else {
        const client = await this.sdkClient();
        signal.throwIfAborted();
        const opened = await client.createSession({
          mcpServers: worker.servers,
          codeMode: 'off',
          trustedMcpTools: worker.trusted,
        });
        if (!opened.ok && opened.error.rpcCode === 429) throw limited();
        if (!opened.ok) throw failure('E_ACP_SESSION', '教材提炼会话建立失败。');
        const handle = (worker.handle = opened.value);
        if (handle.openReport.mcpStatus === 'not_accepted')
          throw failure('E_MCP_REJECTED', '运行时未接受教材工具。');
        await AcpAdapter.configureSession(handle, this.config, sessionConfig);
      }
      if (this.closing || signal.aborted || this.workers.get(lease) !== worker)
        throw failure('E_ACP_SHUTDOWN', '教材任务已结束。');
    } catch (cause) {
      if (cause instanceof BusinessError && cause.code === 'E_ACP_CLOSE') this.errors.add('opening');
      if (worker.handle) await this.closeHandle(worker.handle);
      if (this.workers.get(lease) === worker) this.workers.delete(lease);
      throw cause;
    }
  }

  private worker(lease: AgentPoolLease): Worker {
    const worker = this.workers.get(lease);
    if (!worker) throw failure('E_AGENTPOOL_LEASE', '教材会话已失效。');
    return worker;
  }

  async ask(
    lease: AgentPoolLease,
    prompt: string,
    pages?: readonly AgentImageAttachment[],
  ): Promise<AgentPoolAskResult> {
    const worker = this.worker(lease);
    if (this.closing || worker.pending || worker.opening || !worker.handle)
      throw failure('E_ACP_BUSY', '当前会话不可发送新请求。');
    worker.activity = undefined;
    worker.rateLimited = false;
    worker.nativeTurn = undefined;
    worker.cancellation = undefined;
    worker.pending = this.send(worker, worker.handle, prompt, pages);
    try {
      return await worker.pending;
    } finally {
      worker.pending = undefined;
    }
  }

  private async send(
    worker: Worker,
    handle: NonNullable<Worker['handle']>,
    prompt: string,
    pages?: readonly AgentImageAttachment[],
  ): Promise<AgentPoolAskResult> {
    const turnId = crypto.randomUUID();
    let text = '';
    worker.started = false;
    const unsubscribe = handle.subscribe((event) => {
      if (
        !('isReplay' in event && event.isReplay) &&
        (event.type === 'message_delta' || event.type === 'tool_call')
      ) {
        if (event.type === 'message_delta' && event.role === 'agent') text += event.text ?? '';
        worker.activity = { kind: worker.started ? 'activity' : 'turn_started', turnId, atMs: Date.now() };
      }
    });
    try {
      const images = AcpAdapter.promptImages(pages);
      if (pages && images.length !== pages.length)
        throw failure('E_PDF_IMAGE_MISSING', '章节图片不完整，未发起模型请求。');
      const result = await handle.prompt(prompt, {
        idleTimeoutMs: 3_600_000,
        maxDurationMs: 3_600_000,
        ...(images.length ? { images } : {}),
      });
      if (!result.ok && (worker.cancellation || result.error.code === 'E_ACP_CANCEL_UNCONFIRMED'))
        throw failure('E_ACP_CANCEL_UNCONFIRMED', '引擎未确认停止本章。');
      if (
        !result.ok &&
        (('rpcCode' in result.error && result.error.rpcCode === 429) ||
          result.error.code === 'E_ACP_RATE_LIMIT' ||
          worker.rateLimited)
      )
        throw limited();
      if (!result.ok && result.error.code === 'E_ACP_PROVIDER_FAILED')
        throw failure('E_ACP_PROVIDER_FAILED', '模型报告失败，已停止新请求。请核对额度与待确认章节。');
      if (!result.ok) throw failure('E_ACP_PROMPT', '模型请求失败，未自动重发。');
      const value = result.value as {
        stopReason?: unknown;
        text?: unknown;
        turn?: { status?: string; error?: unknown };
      } | null;
      if (value?.turn?.status === 'failed' && quotaError(value.turn.error)) throw limited();
      const stopReason = typeof value?.stopReason === 'string' ? value.stopReason : 'unknown';
      if (worker.cancellation && (!(await worker.cancellation) || stopReason !== 'cancelled')) {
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
    worker.opening?.controller.abort();
    if (!worker.pending || !worker.handle) return;
    worker.cancellation ??= worker.handle.cancel().then(
      (receipt) => receipt.ok,
      () => false,
    );
  }

  private async wait(action: () => Promise<void>, stage: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        action(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(reject, 5000);
        }),
      ]);
      return true;
    } catch {
      this.errors.add(stage);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  finish(lease: AgentPoolLease): Promise<void> {
    return this.track(this.release(lease).then(() => undefined));
  }

  private async release(lease: AgentPoolLease) {
    const worker = this.workers.get(lease);
    if (!worker) return false;
    if (worker.pending || worker.opening) this.cancel(lease);
    this.workers.delete(lease);
    if (worker.opening) {
      // start() owns the late handle until it closes; even finish() on its own
      // must wait for that cleanup before the caller can remove the workspace.
      const { ready } = worker.opening;
      await this.wait(async () => {
        await Promise.allSettled([ready]);
      }, 'opening');
      return false;
    }
    if (worker.pending)
      await this.wait(async () => {
        await worker.pending;
      }, 'cancel');
    return worker.handle ? this.closeHandle(worker.handle) : true;
  }

  private closeHandle(handle: NonNullable<Worker['handle']>) {
    return this.wait(async () => {
      const removed = 'delete' in handle ? await handle.delete() : undefined;
      const released =
        !removed || (!removed.ok && removed.error.code === 'ACP_UNSUPPORTED')
          ? await handle.close()
          : removed;
      if (!released.ok) throw failure('E_ACP_SHUTDOWN', '教材会话未确认释放。');
    }, 'session');
  }

  status() {
    return { active: this.workers.size, queued: 0, closed: !!this.closing };
  }

  close() {
    return (this.closing ??= Promise.resolve().then(async () => {
      for (const worker of this.workers.values()) worker.opening?.controller.abort();
      await Promise.allSettled(this.transitions);
      await Promise.all([...this.workers.keys()].map((lease) => this.finish(lease)));
      if (this.sdk)
        await this.wait(async () => {
          const client = await this.sdk;
          await client?.disconnect('textbook finished');
        }, 'disconnect');
      this.owner?.released();
      return { closeErrors: [...this.errors], panickedWorkers: 0 };
    }));
  }
}
