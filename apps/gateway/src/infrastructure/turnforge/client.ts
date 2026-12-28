import { AcpAdapter } from '@lexdistill/agent-runtime';
import { BusinessError } from '@lexdistill/shared';
import { DEFAULT_RUNTIME_REGISTRY } from '@yitom/acp-client';
import { sessionConfig } from '../acp/client.js';
import { z } from 'zod';
import type {
  AcpAdapterOptions,
  AcpClientLike,
  AcpSessionHandleLike,
  AcpPromptContentBlockLike,
} from '@lexdistill/agent-runtime';
import { tutorTools } from '../../runtime/context/question-turns.js';
import { SESSION_MCP_SERVER_NAME } from '../../runtime/mcp/session-tool-bridge.js';
import { NativeProcess, failure, type NativeEvent, type HostOptions, type Result } from './process.js';
import { readQuota } from './probe.js';

type Callbacks = Parameters<AcpAdapterOptions['createClient']>[0];
type OpenOptions = NonNullable<Parameters<AcpClientLike['createSession']>[0]>;
const id = z.string().min(1).max(512);
const controls = z
  .object({ steer: z.boolean(), compact: z.boolean(), fork: z.boolean(), rewind: z.boolean() })
  .strict();
const identity = { sessionId: id, restored: z.boolean() };
const acpState = z
  .object({
    controls,
    audio: z.boolean(),
    configOptions: z.array(z.unknown()),
    modes: z.array(z.object({ id }).strict()),
    commands: z.array(z.object({ name: id }).strict()),
  })
  .strict();
const opened = z.union([
  z
    .object({ ...identity, model: id, effort: id.nullable(), audio: z.boolean().nullable(), controls })
    .strict(),
  acpState.extend(identity),
]);
const endpoint = z
  .object({
    name: z.literal(SESSION_MCP_SERVER_NAME),
    type: z.literal('http'),
    url: z.string(),
    headers: z.array(z.never()).max(0),
  })
  .strict();
const denied = z.object({ blocked: z.literal(true) }).strict();
const terminal = z
  .object({
    stopReason: z.enum(['end_turn', 'cancelled', 'max_tokens', 'max_turn_requests', 'refusal']),
    state: acpState.optional(),
  })
  .strict();

export class TurnForgeClient implements AcpClientLike {
  readonly selectsAtOpen = true;
  private readonly workers = new Set<NativeProcess>();
  private closed = false;
  constructor(
    private readonly host: HostOptions,
    private readonly callbacks: Callbacks,
  ) {}

  async connect() {
    // The CLI is started lazily for each isolated session.
    return this.closed ? failure('E_ACP_CLOSED') : { ok: true as const, value: null };
  }

  async createSession(
    opts: OpenOptions = {},
    chapter?: { index: number; url: string },
  ): Promise<Result<AcpSessionHandleLike>> {
    if (this.closed) return failure('E_ACP_CLOSED');
    if (opts.signal?.aborted) return failure('E_ACP_CANCELLED');
    const specs = z
      .array(endpoint)
      .max(1)
      .safeParse(opts.mcpServers ?? []);
    if (!specs.success) return failure('E_ACP_CONFIG');
    const resume = opts.resumeSessionId ?? null;
    if (opts.restorePolicy === 'restore-only' && !resume) return failure('E_ACP_RESTORE_UNCONFIRMED');
    if (chapter && (resume || !opts.selection?.ephemeral || specs.data.length))
      return failure('E_ACP_CONFIG');
    const mcp = chapter?.url ?? specs.data[0]?.url;
    let worker: NativeProcess | undefined;
    const abort = () => {
      void worker?.finish();
    };
    let attached = false;
    try {
      const connection = (worker = new NativeProcess(this.host));
      this.workers.add(connection);
      opts.signal?.addEventListener('abort', abort, { once: true });
      void connection.exited.then(() => this.workers.delete(connection));
      const selection = opts.selection;
      const result = await connection.request({
        op: 'open',
        resume,
        mcp,
        chapter: chapter?.index,
        requireImage: this.host.requireImage,
        ...(!this.host.plugin ? { model: selection?.model, effort: selection?.effort } : {}),
        ephemeral: selection?.ephemeral ?? false,
      }).result;
      if (opts.signal?.aborted) return failure('E_ACP_CANCELLED');
      if (!result.ok) return result;
      const parsed = opened.safeParse(result.value);
      if (this.closed || !connection.live || !parsed.success) return failure();
      const report = parsed.data;
      if (report.restored !== !!resume || (resume && report.sessionId !== resume)) {
        return failure('E_ACP_RESTORE_UNCONFIRMED');
      }
      if (this.host.plugin ? !('configOptions' in report) : !('model' in report)) return failure();
      if (
        'model' in report &&
        ((selection?.model && report.model !== selection.model) ||
          (selection?.effort ?? null) !== report.effort)
      )
        return failure('E_ACP_CONFIG');
      const session = new NativeSession(connection, this.callbacks, report, !!chapter, this.host.plugin?.id);
      if (this.host.plugin && selection) {
        try {
          await AcpAdapter.configureSession(session, selection, sessionConfig);
        } catch {
          return failure(opts.signal?.aborted ? 'E_ACP_CANCELLED' : 'E_ACP_CONFIG');
        }
        if (opts.signal?.aborted) return failure('E_ACP_CANCELLED');
      }
      attached = true;
      return { ok: true, value: session };
    } catch {
      return failure();
    } finally {
      opts.signal?.removeEventListener('abort', abort);
      if (!attached && worker && !(await worker.finish())) return failure('E_ACP_CLOSE');
    }
  }

  async disconnect() {
    this.closed = true;
    const closed = await Promise.all(Array.from(this.workers, (worker) => worker.finish()));
    if (closed.includes(false))
      throw new BusinessError('E_ACP_CLOSE', '原生 Agent 进程未正常退出。', 'AGENT_RUNTIME');
  }
}

class NativeSession implements AcpSessionHandleLike {
  readonly localPermissionPolicy = true;
  readonly sessionId: string;
  readonly openReport;
  readonly capabilities;
  private state: z.infer<typeof acpState> | undefined;
  private turn?: { id: number; abort: AbortController } | undefined;
  private closing?: Promise<Result>;
  private trusted = new Set<string>();

  constructor(
    private readonly worker: NativeProcess,
    private readonly callbacks: Callbacks,
    private readonly report: z.infer<typeof opened>,
    private readonly chapter: boolean,
    private readonly plugin: string | undefined,
  ) {
    this.sessionId = report.sessionId;
    this.state = 'configOptions' in report ? report : undefined;
    this.openReport = { sessionId: this.sessionId, sessionRestored: report.restored };
    this.capabilities = {
      audioPromptSupport: report.audio === null ? 'unknown' : report.audio ? 'supported' : 'unsupported',
    };
  }

  get controls() {
    const controls = (this.state ?? this.report).controls;
    return {
      steering: controls.steer ? 'inject' : 'queue',
      fork: controls.fork && 'tip',
      rewind: controls.rewind && 'conversation',
      compact: controls.compact && 'plain',
    };
  }
  get configOptions() {
    return this.state?.configOptions;
  }
  get availableCommands() {
    return this.state?.commands;
  }
  get modes() {
    return { availableModes: this.state?.modes ?? [] };
  }

  async prompt(text: string, options?: Parameters<AcpSessionHandleLike['prompt']>[1]) {
    if (this.closing || this.turn) return failure('E_ACP_BUSY');
    const blocks: AcpPromptContentBlockLike[] = options?.blocks ?? [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(options?.images ?? []).map((image) => ({ type: 'image' as const, ...image })),
    ];
    const abort = new AbortController();
    const request = this.worker.request(
      { op: 'prompt', blocks },
      this.chapter ? 3_610_000 : 550_000,
      (event) => this.update(event, abort.signal),
    );
    this.turn = { id: request.id, abort };
    try {
      const result = await request.result;
      if (!result.ok) return result;
      if (denied.safeParse(result.value).success) return failure('E_TEXT_TOOLS');
      const parsed = terminal.safeParse(result.value);
      if (!parsed.success || !!parsed.data.state !== !!this.plugin) return failure();
      if (parsed.data.state) this.state = parsed.data.state;
      return { ok: true as const, value: { stopReason: parsed.data.stopReason } };
    } finally {
      abort.abort();
      this.turn = undefined;
    }
  }

  private update(event: NativeEvent, signal: AbortSignal) {
    if (signal.aborted || event.turn !== this.turn?.id) return;
    const sessionId = this.sessionId;
    switch (event.event) {
      case 'activity':
        if (this.chapter) this.callbacks.onSessionEvent?.({ sessionId, type: 'tool_call' });
        break;
      case 'usage':
        this.callbacks.onSessionUpdate({
          sessionId,
          update: { sessionUpdate: 'usage_update', used: event.used, size: event.size },
        });
        break;
      case 'permission':
      case 'approval':
        void this.answer(event, signal);
        break;
      default:
        this.callbacks.onSessionEvent?.({
          sessionId,
          type: 'message_delta',
          role: event.event === 'text' ? 'agent' : 'thought',
          text: event.text,
        });
    }
  }

  private async answer(
    event: Extract<NativeEvent, { event: 'approval' | 'permission' }>,
    signal: AbortSignal,
  ) {
    const { turn, ticket } = event;
    let allow = false;
    try {
      const choice = await this.callbacks.onPermissionRequest({
        sessionId: this.sessionId,
        signal,
        ...(event.event === 'approval'
          ? {
              rememberReadOnlyTool: tutorTools.some((name) => name === event.tool),
              mcpToolName: event.tool,
              toolCall: { title: event.tool },
            }
          : {
              toolCall: { title: event.title },
              nonAutoApprovable: event.confirm,
              ...(event.scope ? { nativeScope: event.scope } : {}),
              ...(event.warning ? { securityWarning: { message: event.warning } } : {}),
            }),
        allowOptionId: 'allow_once',
      });
      allow = choice.outcome === 'selected' && choice.optionId === 'allow_once';
    } catch {
      /* deny on a failed decision */
    }
    if (signal.aborted || this.turn?.id !== turn) return;
    const sent = await this.worker.request({ op: 'answer', turn, ticket, allow }, 5_000).result;
    if (!sent.ok && !signal.aborted) await this.worker.finish();
  }

  async cancel() {
    if (!this.turn) return failure('E_TURN_NOT_ACTIVE');
    this.turn.abort.abort();
    return this.worker.request({ op: 'cancel', turn: this.turn.id }, 5_000).result;
  }

  async steer(text: string) {
    if (!this.turn || this.turn.abort.signal.aborted) return failure('E_TURN_NOT_ACTIVE');
    return this.worker.request({ op: 'steer', turn: this.turn.id, text }).result;
  }

  private async configure(command: Record<string, string>) {
    if (!this.plugin || this.turn || this.closing) return failure('E_ACP_UNSUPPORTED');
    const result = await this.worker.request(command).result;
    if (!result.ok) return result;
    const parsed = acpState.safeParse(result.value);
    if (!parsed.success) return failure();
    this.state = parsed.data;
    return { ok: true as const, value: { configOptions: this.state.configOptions } };
  }
  async setConfigOption(key: string, value: string | boolean) {
    if (typeof value !== 'string') return failure('E_ACP_UNSUPPORTED');
    return this.configure({ op: 'configure', key, value });
  }
  setMode(mode: string) {
    return this.configure({ op: 'mode', mode });
  }
  compact() {
    return this.worker.request({ op: 'compact' }, 185_000).result;
  }
  rewind({ numTurns }: { numTurns: number }) {
    return this.worker.request({ op: 'rewind', count: numTurns }).result;
  }
  async getQuota() {
    if (this.plugin) return (await DEFAULT_RUNTIME_REGISTRY.get(this.plugin)?.quota?.probeQuota?.()) ?? null;
    return readQuota(this.worker);
  }

  async forkSavedThread() {
    const result = await this.worker.request({ op: 'fork' }).result;
    if (!result.ok) return result;
    const branch = z.object({ sessionId: id }).strict().safeParse(result.value);
    return branch.success ? { ok: true as const, value: branch.data.sessionId } : failure();
  }

  // turnforge-controls has already checked the live, host-registered READ tool list.
  setTrustedMcpTools(rules: { serverName: string; tools: string[] }[]) {
    if (this.turn || this.closing || rules.some((r) => r.serverName !== SESSION_MCP_SERVER_NAME))
      return failure();
    this.trusted = new Set(rules.flatMap((r) => r.tools));
    return { ok: true, value: null };
  }
  isTrustedTool(name: string) {
    return this.trusted.has(name);
  }

  close() {
    return (this.closing ??= this.release());
  }
  delete() {
    return (this.closing ??= this.release(true));
  }
  private async release(remove = false) {
    this.turn?.abort.abort();
    this.trusted.clear();
    const receipt = await this.worker.request({ op: 'close', delete: remove }, 6_000).result;
    const clean = await this.worker.finish();
    return clean && receipt.ok && receipt.value === null ? receipt : failure('E_ACP_CLOSE');
  }
}
