import type { ToolDefinition } from '@lexdistill/tool-core';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { AgentAdapter, CreateSessionOptions } from '../../contracts/adapter.js';
import type { AgentSession } from '../../contracts/session.js';
import type { AgentEvent } from '../../contracts/event.js';
import type { AgentInput } from '../../contracts/context.js';

/**
 * ACP 适配器（Phase 1 可用版；包 public surface 仍不导出，接线前先过网关评审）。
 *
 * 与旧 App Server 通路的关键差异：
 * - 工具不走 in-process executeTool：调用方经 `buildMcpServers` 把 ToolDefinition
 *   装成 MCP 服务器，`session/new|resume|load` 全程携带（resume 带工具，旧线程
 *   工具冻结问题不存在）。
 * - MCP 工具由 Agent 直调 MCP 服务器，宿主看不到 TOOL_CALL：`submitToolResult`
 *   明确拒绝（E_ACP_MCP_DIRECT），不伪造成功。
 * - 审批走 ACP `session/request_permission`：approvalPolicy never/缺席自动放行
 *   （与当前 vocab 链路零点击行为一致）；其余策略挂起等前端决策，120s 超时
 *   自动 decline（与旧通路 APPROVAL_TIMEOUT_MS 同口径）。
 * - 中断通过 `handle.cancel()` 转发 ACP `session/cancel`（老 mock 无 cancel 时回落 E_ACP_UNSUPPORTED）；
 *   steer 仍明确拒绝（E_ACP_UNSUPPORTED）；单 adapter 只建连一次。
 */

export interface AcpSessionLifecycleResult {
  ok: true;
  value?: unknown;
}

export interface AcpSessionFailureResult {
  ok: false;
  error: { code?: string; message: string };
}

export type AcpPromptContentBlockLike =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string }
  | { type: 'audio'; mimeType: string; data: string };

export interface AcpSessionOpenReportLike {
  sessionId?: string;
  requestedSessionId?: string | null;
  restoreMethod?: string;
  sessionRestored?: boolean;
  mcpStatus?: 'none' | 'accepted' | 'not_accepted';
}

export interface AcpSessionEventLike {
  sessionId: string;
  raw?: Record<string, unknown>;
  isReplay?: boolean;
  type: string;
  role?: 'user' | 'agent' | 'thought';
  text?: string;
  content?: Record<string, unknown>;
}

export interface AcpSessionHandleLike {
  readonly sessionId: string;
  /** SDK 侧已合并顶层 models 方言的 configOptions（网关用它发现真实 configId）。 */
  readonly configOptions?: unknown;
  /** SDK 建会话/恢复结果报告（感知 restoreMethod、sessionRestored 与 mcpStatus）。 */
  readonly openReport?: AcpSessionOpenReportLike | undefined;
  prompt(
    text: string,
    options?: {
      timeoutMs?: number;
      idleTimeoutMs?: number;
      maxDurationMs?: number;
      images?: AcpPromptImage[];
      blocks?: AcpPromptContentBlockLike[];
    },
  ): Promise<
    | { ok: true; value: unknown }
    | AcpSessionFailureResult
  >;
  setConfigOption(configId: string, value: string | boolean): Promise<
    | { ok: true; value: unknown }
    | AcpSessionFailureResult
  >;
  cancel?: () => Promise<AcpSessionLifecycleResult | AcpSessionFailureResult>;
  close?: () => Promise<AcpSessionLifecycleResult | AcpSessionFailureResult>;
  delete?: () => Promise<AcpSessionLifecycleResult | AcpSessionFailureResult>;
}

export interface AcpPermissionPayload {
  sessionId?: string;
  toolCall?: { id?: string; title?: string; kind?: string };
  params: Record<string, unknown>;
}

export type AcpPermissionResolution =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' };

export interface AcpClientLike {
  connect(): Promise<
    | { ok: true; value: unknown }
    | AcpSessionFailureResult
  >;
  createSession(options?: {
    resumeSessionId?: string | null;
    restorePolicy?: 'restore-or-create' | 'restore-only';
    mcpServers?: unknown[];
    mcpHealth?: unknown;
    codeMode?: 'on' | 'off';
    suppressReplayUpdates?: boolean;
  }): Promise<
    | { ok: true; value: AcpSessionHandleLike }
    | AcpSessionFailureResult
  >;
  disconnect(reason?: string): Promise<void>;
}

export interface AcpAdapterOptions {
  createClient: (callbacks: {
    onSessionUpdate: (params: Record<string, unknown>) => void;
    onSessionEvent?: (event: AcpSessionEventLike) => void;
    onPermissionRequest: (payload: AcpPermissionPayload) => Promise<AcpPermissionResolution>;
    onLog: (level: 'info' | 'warn' | 'error', message: string, meta?: unknown) => void;
    onStderrLine: (line: string) => void;
  }) => AcpClientLike | Promise<AcpClientLike>;
  /** 把本轮 ToolDefinition 装成 ACP mcpServers（网关侧提供 HTTP 桥实现）。 */
  buildMcpServers: (
    tools: ToolDefinition[],
    context?: { userId: string; sessionId: string; codeMode?: 'auto' | 'on' | 'off' | undefined } | undefined,
  ) => Promise<unknown[]> | unknown[];
  /** 判别该 MCP spec 是否已在网关桥侧启用 Pi Code Mode（避免与 Agent 侧 PTC 重复套壳）。 */
  isGatewayCodemodeActive?: ((spec: unknown) => boolean) | undefined;
  /** 由 spec 反查桥 token（网关侧维护映射；会话 close 即 revoke）。 */
  resolveMcpToken?: ((spec: unknown) => string | undefined) | undefined;
  /** 由 spec 反查 MCP 连接健康监测器（0.3.0 长会话自愈）。 */
  resolveMcpHealth?: ((spec: unknown) => unknown) | undefined;
  revokeMcpServer?: ((token: string) => void) | undefined;
  /**
   * 从会话 configOptions 发现真实 configId（各 Agent 命名不一：reasoning_effort /
   * reasoning-effort / effort……）。缺席时回落硬编码（model / reasoning_effort）。
   * 注入式：解析归 SDK 消费者（网关），适配器保持对 SDK 包零依赖。
   */
  describeConfigIds?:
    | ((configOptions: unknown) => { model: string | null; effort: string | null })
    | undefined;
  /**
   * 变体思考档应用解析（方括号变体路）：把（模型，档位）翻成 listed 模型 id，
   * 调用方以此 id 改写模型设置。返回 null 表示不可解析（调用方警告跳过）。
   */
  resolveThinkingModelId?:
    | ((configOptions: unknown, effort: string, modelHint?: string) => { configId: string; value: string } | null)
    | undefined;
  /** 诊断透出（spike/test）；生产不接。 */
  debugUpdates?: ((params: Record<string, unknown>) => void) | undefined;
  debugLog?: ((level: string, message: string) => void) | undefined;
}

/** ACP prompt 图片块（acp-client promptSession 原生支持；适配器只做内存态透传）。 */
export interface AcpPromptImage {
  /** base64 图片数据（调用方 PNG 字节现编现弃，不落盘）。 */
  data: string;
  mimeType: string;
}

/**
 * ACP 首消息前置（唯一口径）：ACP `session/new` 无 systemPrompt 通道，
 * 身份/角色指令只能随首条消息下达；具原生 systemPrompt 能力的通路走原生通道，不加料。
 * 调用方在 `session.send` 前组装，不分支适配器类型（instanceof 内聚于此）。
 */
export function resolveAgentFirstMessage(
  session: AgentSession,
  systemPrompt: string,
  message: string,
): string {
  if (session instanceof AcpAgentSession) {
    const head = systemPrompt.trim();
    return head ? `${head}\n\n${message}` : message;
  }
  return message;
}

/**
 * 会话图片附件 → ACP 图片块（纯函数，便于单测锁定映射口径）。
 * 空/零字节附件丢弃；调用方（批路由）负责张数与总字节预算。
 */
export function promptImagesFromAttachments(
  attachments: readonly { png: Uint8Array }[] | undefined,
): AcpPromptImage[] {
  if (!attachments) return [];
  return attachments
    .filter((item) => item && item.png && item.png.length > 0)
    .map((item) => ({ data: Buffer.from(item.png).toString('base64'), mimeType: 'image/png' }));
}

export function promptBlocksFromInput(
  message: string,
  images: readonly AcpPromptImage[],
  audioAttachments: readonly { bytes: Uint8Array; mimeType: string }[] | undefined,
): AcpPromptContentBlockLike[] {
  const blocks: AcpPromptContentBlockLike[] = [];
  if (message) blocks.push({ type: 'text', text: message });
  for (const image of images) {
    blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data });
  }
  for (const audio of audioAttachments ?? []) {
    if (audio && audio.bytes && audio.bytes.length > 0 && audio.mimeType) {
      blocks.push({
        type: 'audio',
        mimeType: audio.mimeType,
        data: Buffer.from(audio.bytes).toString('base64'),
      });
    }
  }
  return blocks;
}

const APPROVAL_TIMEOUT_MS = 120_000;

function toBusinessError(code: string, message: string): BusinessError {
  return new BusinessError(code, message, 'AGENT_RUNTIME', true);
}

/** 从 permission options 挑允许项（与 @yitom/acp-client pickAllowOptionId 同规则，免跨包依赖）。 */
function pickAllowOptionId(params: Record<string, unknown>): string | null {
  const options = params['options'];
  if (!Array.isArray(options)) return null;
  const idOf = (item: unknown): string | null => {
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    if (typeof record['optionId'] === 'string') return record['optionId'];
    if (typeof record['id'] === 'string') return record['id'];
    return null;
  };
  for (const item of options) {
    const id = idOf(item);
    const kind = item && typeof item === 'object' ? (item as Record<string, unknown>)['kind'] : undefined;
    if (id && typeof kind === 'string' && (kind.includes('allow') || kind === 'allow_once' || kind === 'allow_always')) return id;
  }
  for (const item of options) {
    const id = idOf(item);
    if (id) return id;
  }
  return null;
}

function sessionIdOf(params: Record<string, unknown>): string | null {
  const direct = params['sessionId'];
  if (typeof direct === 'string' && direct) return direct;
  return null;
}

/** Agent 原生上下文用量（`usage_update`：{used, size}，如下游 exemplar 同款只读透传）。 */
export interface AcpContextUsage {
  used: number;
  size: number;
}

function usageOf(params: Record<string, unknown>): AcpContextUsage | null {
  const update = params['update'] as Record<string, unknown> | undefined;
  if (!update || typeof update !== 'object' || update['sessionUpdate'] !== 'usage_update') return null;
  const used = update['used'];
  const size = update['size'];
  if (typeof used !== 'number' || !Number.isFinite(used) || typeof size !== 'number' || !Number.isFinite(size)) return null;
  return { used, size };
}

function chunkTextOf(params: Record<string, unknown>): { kind: 'text' | 'thought'; text: string } | null {
  // 实测 ACP 会话形状：{ sessionId, update: { sessionUpdate: 'agent_message_chunk'|'agent_thought_chunk',
  //   content: { type: 'text', text } } }。只认此形状，不猜。
  const update = params['update'] as Record<string, unknown> | undefined;
  if (!update || typeof update !== 'object') return null;
  const content = update['content'] as Record<string, unknown> | undefined;
  const text = content && content['type'] === 'text' && typeof content['text'] === 'string' ? content['text'] : null;
  if (!text) return null;
  if (update['sessionUpdate'] === 'agent_thought_chunk') return { kind: 'thought', text };
  if (update['sessionUpdate'] === 'agent_message_chunk') return { kind: 'text', text };
  return null;
}

interface PendingApproval {
  approvalId: string;
  action: string;
  description: string;
  allowOptionId: string | null;
  resolve: (resolution: AcpPermissionResolution) => void;
  timer: ReturnType<typeof setTimeout>;
}

let approvalSeq = 0;

export class AcpAgentSession implements AgentSession {
  public readonly toolSpecs?: readonly {
    name: string; businessName: string; description: string; inputSchema: Record<string, unknown>;
  }[];
  public readonly sessionId: string;
  public readonly threadId?: string;

  private readonly updates: Record<string, unknown>[] = [];
  private readonly approvals: PendingApproval[] = [];
  private readonly inflight = new Map<string, PendingApproval>();
  private readonly resolvedEvents: AgentEvent[] = [];
  private lastUsage: AcpContextUsage | null = null;
  private mcpTokens: string[] = [];
  private readonly setupWarnings: string[] = [];
  private waiters: Array<() => void> = [];
  private promptDone = false;
  private readonly autoApprove: boolean;

  constructor(
    sessionId: string,
    acpSessionId: string,
    private readonly handle: AcpSessionHandleLike,
    toolSpecs: NonNullable<AcpAgentSession['toolSpecs']>,
    approvalPolicy: string | undefined,
    private readonly mcpRevoke?: ((token: string) => void) | undefined,
    private readonly lifecycle?: { ephemeral?: boolean; onClose?: () => void } | undefined,
  ) {
    this.sessionId = sessionId;
    this.threadId = acpSessionId;
    this.toolSpecs = toolSpecs;
    this.autoApprove = !approvalPolicy || approvalPolicy === 'never';
  }

  public attachMcpTokens(tokens: string[]): void {
    this.mcpTokens = [...tokens];
  }

  /** 桥 token 列表（批处理收割调用记录用；revoke 后失效，先收割后 close）。 */
  public listMcpTokens(): string[] {
    return [...this.mcpTokens];
  }

  /** 建会话时的偏好降级提醒（模型/思考深度未生效），调用方合并进 turn 回执 toast。 */
  public drainSetupWarnings(): string[] {
    return this.setupWarnings.splice(0);
  }

  /** @internal 适配器建会话时写入 */
  public noteSetupWarnings(warnings: string[]): void {
    for (const warning of warnings) {
      if (warning) this.setupWarnings.push(warning);
    }
  }

  public pushUpdate(params: Record<string, unknown>): void {
    // 恢复历史回放通知不混入当前活跃回合输出（若由调用方传入 isReplay 标记则直接忽略）。
    if (params['isReplay'] === true) return;
    const usage = usageOf(params);
    if (usage) this.lastUsage = usage;
    this.updates.push(params);
    this.wake();
  }

  /** 结构化事件入口（@yitom/acp-client onSessionEvent）；避免调用方手工解析原始方言。 */
  public pushSessionEvent(event: AcpSessionEventLike): void {
    if (event.isReplay === true) return;
    if (event.raw && typeof event.raw === 'object') {
      const usage = usageOf(event.raw);
      if (usage) this.lastUsage = usage;
    }
    if (event.type === 'message_delta' && typeof event.text === 'string' && event.text.length > 0) {
      if (event.role === 'agent') {
        this.updates.push({
          sessionId: event.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.text } },
        });
        this.wake();
      } else if (event.role === 'thought') {
        this.updates.push({
          sessionId: event.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.text } },
        });
        this.wake();
      }
    }
  }

  /** 本会话最近一次 Agent 上下文用量（无则 null；调用方进 turn 回执展示）。 */
  public getLastUsage(): AcpContextUsage | null {
    return this.lastUsage ? { ...this.lastUsage } : null;
  }

  public pushApproval(approval: PendingApproval): void {
    this.approvals.push(approval);
    this.wake();
  }

  public requestPermission(payload: AcpPermissionPayload): Promise<AcpPermissionResolution> {
    if (this.autoApprove) {
      const optionId = pickAllowOptionId(payload.params);
      return Promise.resolve(
        optionId ? { outcome: 'selected' as const, optionId } : { outcome: 'cancelled' as const },
      );
    }
    return new Promise<AcpPermissionResolution>((resolve) => {
      const approvalId = `acp-appr-${++approvalSeq}`;
      const approval: PendingApproval = {
        approvalId,
        action: payload.toolCall?.title || payload.toolCall?.kind || '工具调用',
        description: `Agent 请求${payload.toolCall?.title ? `“${payload.toolCall.title}”` : '执行工具'}`,
        allowOptionId: pickAllowOptionId(payload.params),
        resolve,
        timer: setTimeout(() => {
          this.settleApproval(approvalId, 'decline', 'timeout');
        }, APPROVAL_TIMEOUT_MS),
      };
      this.pushApproval(approval);
    });
  }

  public settleApproval(approvalId: string, decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel', reason: 'user' | 'timeout' | 'interrupt' = 'user'): boolean {
    const index = this.approvals.findIndex(item => item.approvalId === approvalId);
    const approval = index >= 0 ? this.approvals.splice(index, 1)[0]! : this.inflight.get(approvalId);
    if (!approval) return false;
    this.inflight.delete(approvalId);
    clearTimeout(approval.timer);
    if (decision === 'accept' || decision === 'acceptForSession') {
      if (approval.allowOptionId) approval.resolve({ outcome: 'selected', optionId: approval.allowOptionId });
      else approval.resolve({ outcome: 'cancelled' });
    } else {
      approval.resolve({ outcome: 'cancelled' });
    }
    this.resolvedEvents.push({ type: 'APPROVAL_RESOLVED', approvalId, decision, reason });
    this.wake();
    return true;
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }

  public notePromptDone(): void {
    this.promptDone = true;
    this.wake();
  }

  private waitForActivity(): Promise<void> {
    if (this.updates.length > 0 || this.approvals.length > 0 || this.resolvedEvents.length > 0 || this.promptDone) return Promise.resolve();
    return new Promise<void>((resolve) => { this.waiters.push(resolve); });
  }

  public async *send(input: AgentInput): AsyncIterable<AgentEvent> {
    this.promptDone = false;
    const message = typeof input.message === 'string' ? input.message : '';
    let finalText: string | null = null;
    let promptError: string | null = null;
    // 流式增量累积：部分运行时（如 opencode）的 prompt 结果不带文本（仅 stopReason/usage），
    // COMPLETED 必须回吐累积文本而非结果信封，否则调用方会用信封覆盖已收到的增量。
    let streamedText = '';
    // 图片附件（扫描版教材页）随 prompt 直传模型；具原生读文件能力的通路走原生读文件，不经过这里。
    const images = promptImagesFromAttachments(input.attachments);
    const hasAudio = (input.audioAttachments ?? []).some(item => item && item.bytes && item.bytes.length > 0);
    // 活跃度超时（180s 空闲）＋总时长兜底（540s），兼容只认 timeoutMs 的旧桩。
    // 仅存在音频附件时构造完整 ContentBlock[]，纯文/图保持原调用形态以兼容已有桩。
    void this.handle.prompt(message, {
      idleTimeoutMs: 180_000,
      maxDurationMs: 540_000,
      timeoutMs: 540_000,
      ...(hasAudio
        ? { blocks: promptBlocksFromInput(message, images, input.audioAttachments) }
        : images.length > 0 ? { images } : {}),
    }).then(
      (result) => {
        if (!result.ok) {
          promptError = `${result.error.code ?? 'E_ACP_PROMPT'}: ${result.error.message}`;
        } else {
          const value = result.value as { text?: unknown; finalOutput?: unknown } | string | null | undefined;
          finalText =
            typeof value === 'string' ? value
            : typeof value?.text === 'string' ? value.text
            : typeof value?.finalOutput === 'string' ? value.finalOutput
            : null;
        }
        this.notePromptDone();
      },
      (cause: unknown) => {
        promptError = String(cause);
        this.notePromptDone();
      },
    );
    for (;;) {
      await this.waitForActivity();
      let next: Record<string, unknown> | undefined;
      while ((next = this.updates.shift())) {
        const chunk = chunkTextOf(next);
        if (chunk?.kind === 'text') {
          streamedText += chunk.text;
          yield { type: 'TEXT_DELTA', delta: chunk.text };
        } else if (chunk?.kind === 'thought') yield { type: 'REASONING_DELTA', delta: chunk.text };
      }
      let approval: PendingApproval | undefined;
      while ((approval = this.approvals.shift())) {
        this.inflight.set(approval.approvalId, approval);
        yield {
          type: 'APPROVAL_REQUESTED',
          approvalId: approval.approvalId,
          action: approval.action,
          description: approval.description,
          riskLevel: 'medium',
          expiresAt: Date.now() + APPROVAL_TIMEOUT_MS,
        };
      }
      let resolved: AgentEvent | undefined;
      while ((resolved = this.resolvedEvents.shift())) {
        yield resolved;
      }
      // prompt 完成后必须排空残留更新再退出，否则尾部增量丢失。
      if (this.promptDone && this.updates.length === 0 && this.approvals.length === 0 && this.resolvedEvents.length === 0) break;
    }
    if (promptError) {
      yield { type: 'ERROR', error: toBusinessError('E_ACP_PROMPT', promptError) };
      return;
    }
    yield { type: 'COMPLETED', finalOutput: finalText ?? streamedText };
  }

  public async submitToolResult(): Promise<Result<void, BusinessError>> {
    return err(toBusinessError('E_ACP_MCP_DIRECT', 'ACP 会话的工具由 Agent 直调 MCP 服务器，宿主不中转结果'));
  }

  public async submitApproval(
    approvalId: string,
    decision: boolean | 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  ): Promise<Result<void, BusinessError>> {
    const normalized = decision === true ? 'accept' : decision === false ? 'decline' : decision;
    const settled = this.settleApproval(approvalId, normalized, 'user');
    if (!settled) return err(toBusinessError('E_ACP_APPROVAL_UNKNOWN', `未知审批 ${approvalId}（可能已超时自动拒绝）`));
    return ok(undefined);
  }

  public async steer(): Promise<Result<void, BusinessError>> {
    return err(toBusinessError('E_ACP_UNSUPPORTED', 'ACP 暂不支持 steer（显式拒绝，不静默）'));
  }

  private cancelAllApprovals(): void {
    for (const approval of this.approvals.splice(0)) {
      clearTimeout(approval.timer);
      approval.resolve({ outcome: 'cancelled' });
      this.resolvedEvents.push({ type: 'APPROVAL_RESOLVED', approvalId: approval.approvalId, decision: 'cancel', reason: 'interrupt' });
    }
    for (const approval of this.inflight.values()) {
      clearTimeout(approval.timer);
      approval.resolve({ outcome: 'cancelled' });
      this.resolvedEvents.push({ type: 'APPROVAL_RESOLVED', approvalId: approval.approvalId, decision: 'cancel', reason: 'interrupt' });
    }
    this.inflight.clear();
    this.wake();
  }

  public async interrupt(): Promise<Result<void, BusinessError>> {
    this.cancelAllApprovals();
    if (typeof this.handle.cancel !== 'function') {
      return err(toBusinessError('E_ACP_UNSUPPORTED', '当前 ACP 会话不支持 interrupt（显式拒绝，不静默）'));
    }
    try {
      const res = await this.handle.cancel();
      if (!res.ok) {
        return err(toBusinessError(res.error.code ?? 'E_ACP_CANCEL', res.error.message));
      }
      return ok(undefined);
    } catch (cause) {
      return err(toBusinessError('E_ACP_CANCEL', cause instanceof Error ? cause.message : String(cause)));
    }
  }

  public async close(): Promise<Result<void, BusinessError>> {
    this.cancelAllApprovals();
    for (const token of this.mcpTokens.splice(0)) {
      try { this.mcpRevoke?.(token); } catch { /* 撤销失败由 sweep 兜底 */ }
    }
    this.lifecycle?.onClose?.();
    // 临时会话优先 delete（彻底清理）；持久会话仅 close（保留历史供后续 resume/load）。
    // 不支持 close/delete 的运行时会返回 ACP_UNSUPPORTED，此处 best-effort 忽略，不阻断宿主的本地释放。
    try {
      if (this.lifecycle?.ephemeral === true && typeof this.handle.delete === 'function') {
        const deleted = await this.handle.delete();
        if (!deleted.ok && deleted.error.code === 'ACP_UNSUPPORTED' && typeof this.handle.close === 'function') {
          await this.handle.close();
        }
      } else if (typeof this.handle.close === 'function') {
        await this.handle.close();
      }
    } catch {
      /* best-effort 远端释放 */
    }
    return ok(undefined);
  }
}

export class AcpAdapter implements AgentAdapter {
  public readonly id = 'acp';
  public readonly name = 'ACP (multi-runtime)';

  private client: AcpClientLike | null = null;
  private readonly sessions = new Map<string, AcpAgentSession>();
  private connectedOnce = false;

  constructor(private readonly options: AcpAdapterOptions) {}

  private async connectOnce(): Promise<void> {
    if (!this.client) {
      throw toBusinessError('E_ACP_CONNECT', 'ACP 客户端未创建');
    }
    const connected = await this.client.connect();
    if (!connected.ok) {
      throw toBusinessError(connected.error.code ?? 'E_ACP_CONNECT', `ACP 连接失败：${connected.error.message}`);
    }
  }

  private async ensureClient(): Promise<AcpClientLike> {
    if (!this.client) {
      this.client = await this.options.createClient({
        onSessionUpdate: (params) => {
          this.options.debugUpdates?.(params);
          const id = sessionIdOf(params);
          if (id) this.sessions.get(id)?.pushUpdate(params);
        },
        onSessionEvent: (event) => {
          if (event.raw) this.options.debugUpdates?.(event.raw);
          if (event.sessionId) this.sessions.get(event.sessionId)?.pushSessionEvent(event);
        },
        onPermissionRequest: async (payload) => this.handlePermission(payload),
        onLog: (level, message) => { this.options.debugLog?.(level, message); },
        onStderrLine: (line) => { this.options.debugLog?.('stderr', line); },
      });
    }
    if (this.connectedOnce) return this.client;
    try {
      await this.connectOnce();
      this.connectedOnce = true;
    } catch (first) {
      // 握手抖动：杀掉毒进程冷启动重试一次；再失败如实抛。
      try { await this.client.disconnect('acp handshake retry'); } catch { /* 忽略清理失败 */ }
      await new Promise(resolve => setTimeout(resolve, 500));
      try {
        await this.connectOnce();
        this.connectedOnce = true;
      } catch {
        throw first;
      }
    }
    return this.client;
  }

  private handlePermission(payload: AcpPermissionPayload): Promise<AcpPermissionResolution> {
    const session = payload.sessionId ? this.sessions.get(payload.sessionId) : undefined;
    if (!session) {
      // 会话尚未登记（竞态）：保守拒绝，不静默放行。
      return Promise.resolve({ outcome: 'cancelled' });
    }
    return session.requestPermission(payload);
  }

  public async createSession(sessionOptions: CreateSessionOptions): Promise<Result<AgentSession, BusinessError>> {
    try {
      const client = await this.ensureClient();
      const tools = sessionOptions.tools ?? [];
      const mcpServers = await this.options.buildMcpServers(tools, {
        userId: sessionOptions.userId,
        sessionId: sessionOptions.sessionId,
        codeMode: sessionOptions.codeMode,
      });
      const mcpHealth = mcpServers.length > 0 ? this.options.resolveMcpHealth?.(mcpServers[0]) : undefined;
      const gatewayCodemode = mcpServers.some(spec => this.options.isGatewayCodemodeActive?.(spec));
      const codeMode = gatewayCodemode
        ? 'off'
        : sessionOptions.codeMode === 'off'
          ? 'off'
          : sessionOptions.codeMode === 'on' || tools.length > 0
            ? 'on'
            : undefined;
      const opened = await client.createSession({
        ...(sessionOptions.resumeThreadId
          ? { resumeSessionId: sessionOptions.resumeThreadId, suppressReplayUpdates: true }
          : {}),
        ...(sessionOptions.restorePolicy ? { restorePolicy: sessionOptions.restorePolicy } : {}),
        ...(mcpHealth !== undefined ? { mcpHealth } : {}),
        ...(codeMode !== undefined ? { codeMode } : {}),
        mcpServers,
      });
      if (!opened.ok) {
        return err(toBusinessError(opened.error.code ?? 'E_ACP_SESSION', `ACP 会话建立失败：${opened.error.message}`));
      }
      const handle = opened.value;
      // 模型/思考深度直通：configId 按会话真实表发现（各 Agent 命名不一），
      // 偏好级失败只警告＋走 Agent 默认，不炸整轮（toast 明示，不静默）。
      const setupWarnings: string[] = [];
      if (sessionOptions.resumeThreadId && handle.openReport?.sessionRestored === false) {
        setupWarnings.push('原会话恢复失败，已自动新建会话（历史上下文未延续）');
      }
      if (tools.length > 0 && handle.openReport?.mcpStatus === 'not_accepted') {
        setupWarnings.push('当前运行时未接受会话 MCP 工具挂载，工具调用可能不可用');
      }
      const discovered = this.options.describeConfigIds?.(handle.configOptions);
      const modelConfigId = discovered?.model || 'model';
      // 级联刷新：部分 Agent（OpenCode）在切模型后动态下发 effort 等二级选项；
      // set 成功回执自带刷新后全量表，后续发现一律以该表为准（初始表只建会话瞬间有效）。
      let liveConfigOptions: unknown = handle.configOptions;
      if (sessionOptions.model) {
        const appliedModel = await handle.setConfigOption(modelConfigId, sessionOptions.model);
        if (!appliedModel.ok) {
          setupWarnings.push(`模型 ${sessionOptions.model} 在当前运行时未生效（${appliedModel.error.message}），已改用运行时默认`);
        } else {
          const refreshed = (appliedModel.value as { configOptions?: unknown } | null)?.configOptions;
          if (refreshed !== undefined) liveConfigOptions = refreshed;
        }
      }
      // 注入器在场但没找到 = 该 Agent 真没有 effort 选项（查过真表），走变体解析；
      // 注入器缺席 = 没查，按 legacy 照发（失败转警告）。一律用级联刷新后的 live 表。
      const liveDiscovered = this.options.describeConfigIds?.(liveConfigOptions);
      const effortConfigId = liveDiscovered ? liveDiscovered.effort : 'reasoning_effort';
      if (sessionOptions.effort && !effortConfigId) {
        // 变体路：档位编码在模型 id 里，改写模型设置（如下游 Inkdown 同款：只发 listed 原值）。
        const variant = this.options.resolveThinkingModelId?.(
          liveConfigOptions,
          sessionOptions.effort,
          sessionOptions.model,
        );
        if (variant) {
          const appliedVariant = await handle.setConfigOption(variant.configId, variant.value);
          if (!appliedVariant.ok) {
            setupWarnings.push(`思考深度 ${sessionOptions.effort} 在当前运行时未生效（${appliedVariant.error.message}），已改用运行时默认`);
          }
        } else {
          setupWarnings.push(`当前运行时无思考深度选项，已忽略 ${sessionOptions.effort}（用运行时默认）`);
        }
      }
      if (sessionOptions.effort && effortConfigId) {
        const appliedEffort = await handle.setConfigOption(effortConfigId, sessionOptions.effort);
        if (!appliedEffort.ok) {
          setupWarnings.push(`思考深度 ${sessionOptions.effort} 在当前运行时未生效（${appliedEffort.error.message}），已改用运行时默认`);
        }
      }
      const tokens = this.options.resolveMcpToken
        ? mcpServers.map(spec => this.options.resolveMcpToken!(spec)).filter((token): token is string => !!token)
        : [];
      const session = new AcpAgentSession(
        sessionOptions.sessionId,
        handle.sessionId,
        handle,
        tools.map(tool => ({ name: tool.name, businessName: tool.name, description: tool.description, inputSchema: {} })),
        sessionOptions.approvalPolicy,
        this.options.revokeMcpServer,
        {
          ephemeral: Boolean(sessionOptions.ephemeral),
          onClose: () => { this.sessions.delete(handle.sessionId); },
        },
      );
      session.attachMcpTokens(tokens);
      session.noteSetupWarnings(setupWarnings);
      this.sessions.set(handle.sessionId, session);
      return ok(session);
    } catch (cause) {
      return err(cause instanceof BusinessError ? cause : toBusinessError('E_ACP_SESSION', String(cause)));
    }
  }

  public async resumeSession(): Promise<Result<AgentSession, BusinessError>> {
    return err(toBusinessError('E_ACP_UNSUPPORTED', '暂不支持无参 resumeSession（显式拒绝）'));
  }

  /** 关闭底层客户端（池释放用；会话级 close 不杀共享进程）。 */
  public async shutdown(reason = 'acp adapter shutdown'): Promise<void> {
    this.sessions.clear();
    if (this.client) {
      try { await this.client.disconnect(reason); } catch { /* 忽略清理失败 */ }
      finally { this.client = null; this.connectedOnce = false; }
    }
  }
}
