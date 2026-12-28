import { controlSession, type Control, type Registration } from 'turnforge-controls';
import { ApprovalPolicy } from './approval-policy.js';
import type { ToolDefinition } from '@lexdistill/tool-core';
import { audioBlockReason, audioSupport, BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { AgentAdapter, CreateSessionOptions } from '../../contracts/adapter.js';
import type { AgentSession } from '../../contracts/session.js';
import type { AgentEvent } from '../../contracts/event.js';
import type { AgentInput } from '../../contracts/context.js';

/**
 * ACP 会话与领域事件适配。
 * - 工具不走 in-process executeTool：调用方经 `buildMcpServers` 把 ToolDefinition
 *   装成 MCP 服务器，`session/new|resume|load` 全程携带（resume 带工具，旧线程
 *   工具冻结问题不存在）。
 * - MCP 工具由 Agent 直调 MCP 服务器，宿主看不到 TOOL_CALL：`submitToolResult`
 *   明确拒绝（E_ACP_MCP_DIRECT），不伪造成功。
 * - 普通审批按会话策略处理，警告、提问与强制确认不会被自动放行。
 *   后台任务仅允许当前端点已核验的专用工具。
 * - 中断需要原请求返回取消回执。会话控制按运行时能力执行。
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

function permissionMode(policy: string | undefined) {
  if (!policy || policy === 'never') return 'auto' as const;
  return policy === 'session' ? 'session' as const : 'manual' as const;
}

export interface AcpSessionHandleLike {
  readonly sessionId: string;
  /** A detached branch is already persisted by the native runtime. */
  forkSavedThread?: () => Promise<{ok:true;value:string} | AcpSessionFailureResult>;
  /** Only evaluated after a live MCP endpoint validates the requested tool. */
  isTrustedTool?: (name:string) => boolean;
  readonly localPermissionPolicy?: true;
  /** SDK 侧已合并顶层 models 方言的 configOptions（网关用它发现真实 configId）。 */
  readonly controls?: unknown;
  readonly modes?: unknown;
  readonly availableCommands?: unknown;
  readonly configOptions?: unknown;
  readonly capabilities?: { audioPromptSupport?: unknown };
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
  params?: Record<string, unknown>;
  kind?: 'permission' | 'question' | 'elicitation';
  securityWarning?: { title?: string; message?: string };
  /** Private reference to identical request data held by this session's worker. */
  nativeScope?: string;
  rememberReadOnlyTool?: boolean;
  mcpToolName?: string;
  sessionId?: string;
  toolCall?: { id?: string; title?: string; kind?: string };
  allowOptionId: string | null;
  nonAutoApprovable?: boolean;
  signal?: AbortSignal;
}

export type AcpPermissionResolution =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' };

export interface AcpClientLike {
  /** Native workers are independent and validate model selection while opening. */
  readonly selectsAtOpen?: true;
  connect(): Promise<
    | { ok: true; value: unknown }
    | AcpSessionFailureResult
  >;
  createSession(options?: {
    signal?: AbortSignal;
    selection?: Pick<CreateSessionOptions, 'model' | 'effort' | 'ephemeral'>;
    resumeSessionId?: string | null;
    restorePolicy?: 'restore-or-create' | 'restore-only';
    mcpServers?: unknown[];
    mcpHealth?: unknown;
    codeMode?: 'on' | 'off';
    permissionMode?: 'manual' | 'auto' | 'session';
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
    context?: { userId: string; sessionId: string; discoverTools?: boolean | undefined; codeMode?: 'auto' | 'on' | 'off' | undefined } | undefined,
  ) => Promise<unknown[]> | unknown[];
  /** 判别该 MCP spec 是否已在网关桥侧启用 Pi Code Mode（避免与 Agent 侧 PTC 重复套壳）。 */
  isGatewayCodemodeActive?: ((spec: unknown) => boolean) | undefined;
  /** 由 spec 反查桥 token（网关侧维护映射；会话 close 即 revoke）。 */
  canRequestMcpTool?: (token: string, name: string) => boolean;
  resolveMcpToken?: ((spec: unknown) => string | undefined) | undefined;
  /** 由 spec 反查 MCP 连接健康监测器（0.3.0 长会话自愈）。 */
  resolveMcpHealth?: ((spec: unknown) => unknown) | undefined;
  waitForMcpDiscovery?: (spec: unknown, signal?: AbortSignal) => Promise<void>;
  revokeMcpServer?: ((token: string) => void | Promise<void>) | undefined;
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
  confirmed: (decision: string) => void;
  action: string;
  description: string;
  allowOptionId: string | null;
  resolve: (resolution: AcpPermissionResolution) => void;
  timer: ReturnType<typeof setTimeout>;
}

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
  private activePrompt?: ReturnType<AcpSessionHandleLike['prompt']>;
  private stopping = false;
  private draining?: Promise<boolean>;
  private closing?: Promise<Result<void, BusinessError>>;
  private cancelling?: Promise<Result<void, BusinessError>>;
  private policy: ApprovalPolicy;
  private approvalMode: ReturnType<typeof permissionMode>;

  constructor(
    sessionId: string,
    acpSessionId: string,
    private readonly handle: AcpSessionHandleLike,
    toolSpecs: NonNullable<AcpAgentSession['toolSpecs']>,
    approvalPolicy: string | undefined,
    private readonly mcpRevoke?: ((token: string) => void | Promise<void>) | undefined,
    private readonly lifecycle?: { ephemeral?: boolean; taskToolsOnly?: boolean; onClose?: () => void; disconnectIfExclusive?: () => Promise<boolean> } | undefined,
  ) {
    this.sessionId = sessionId;
    this.threadId = acpSessionId;
    this.toolSpecs = toolSpecs;
    this.policy = new ApprovalPolicy(approvalPolicy);
    this.approvalMode = permissionMode(approvalPolicy);
  }

  get audioPromptSupport() {
    return audioSupport(this.handle.capabilities?.audioPromptSupport);
  }

  public attachMcpTokens(tokens: string[]): void {
    this.mcpTokens = [...tokens];
  }

  /** 桥 token 列表（批处理收割调用记录用；revoke 后失效，先收割后 close）。 */
  public listMcpTokens(): string[] {
    return [...this.mcpTokens];
  }

  /** 恢复与工具挂载提醒，调用方合并进 turn 回执 toast。 */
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
    if (this.stopping || params['isReplay'] === true) return;
    const usage = usageOf(params);
    if (usage) this.lastUsage = usage;
    if (!this.activePrompt || this.promptDone) return;
    this.updates.push(params);
    this.wake();
  }

  /** 结构化事件入口（@yitom/acp-client onSessionEvent）；避免调用方手工解析原始方言。 */
  public pushSessionEvent(event: AcpSessionEventLike): void {
    if (this.stopping || !this.activePrompt || this.promptDone || event.isReplay === true) return;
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
    const { signal, allowOptionId } = payload;
    if (!allowOptionId || signal?.aborted || this.stopping || !this.activePrompt || this.promptDone) {
      return Promise.resolve({ outcome: 'cancelled' });
    }
    if (payload.sessionId && payload.sessionId !== this.threadId) return Promise.resolve({ outcome: 'cancelled' });
    // The adapter first checks the live MCP token. Batch jobs also require
    // an exact tool name and never answer permission questions interactively.
    const task = this.lifecycle?.taskToolsOnly === true;
    if (task && (!payload.mcpToolName || !this.toolSpecs?.some(tool=>tool.name===payload.mcpToolName))) {
      return Promise.resolve({ outcome: 'cancelled' });
    }
    const trusted = task || (!!payload.mcpToolName && this.handle.isTrustedTool?.(payload.mcpToolName) === true);
    const policy = this.policy.evaluate(payload, trusted);
    if (policy.automatic) {
      return Promise.resolve({ outcome: 'selected', optionId: allowOptionId });
    }
    if(task)return Promise.resolve({outcome:'cancelled'});
    return new Promise<AcpPermissionResolution>((resolve) => {
      const approvalId = `acp-appr-${crypto.randomUUID()}`;
      const abort = () => this.settleApproval(approvalId, 'cancel', 'interrupt');
      signal?.addEventListener('abort', abort, { once: true });
      const approval: PendingApproval = {
        approvalId,
        confirmed: policy.confirmed,
        action: payload.toolCall?.title || payload.toolCall?.kind || '工具调用',
        description: [payload.securityWarning?.title, payload.securityWarning?.message].filter(Boolean).join(' · ') ||
          `Agent 请求${payload.toolCall?.title ? `“${payload.toolCall.title}”` : '执行工具'}`,
        allowOptionId,
        resolve: resolution => {
          signal?.removeEventListener('abort', abort);
          resolve(resolution);
        },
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
      if (reason === 'user') approval.confirmed(decision);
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

  get busy() { return !!this.activePrompt && !this.promptDone; }
  get retired() { return this.stopping || !!this.closing; }

  public notePromptDone(): void {
    this.promptDone = true;
    this.cancelAllApprovals();
  }

  private waitForActivity(): Promise<void> {
    if (this.updates.length > 0 || this.approvals.length > 0 || this.resolvedEvents.length > 0 || this.promptDone) return Promise.resolve();
    return new Promise<void>((resolve) => { this.waiters.push(resolve); });
  }

  public async *send(input: AgentInput): AsyncIterable<AgentEvent> {
    if (this.stopping || (this.activePrompt && !this.promptDone)) {
      yield { type: 'ERROR', error: toBusinessError('E_ACP_BUSY', '会话已停止或正在处理其他回合。') };
      return;
    }
    const hasAudio = !!input.audioAttachments?.length;
    if (hasAudio) {
      const reason = audioBlockReason(this.audioPromptSupport);
      if (reason || input.audioAttachments!.some(item => !item.bytes?.length || !item.mimeType)) {
        yield { type: 'ERROR', error: toBusinessError('E_AUDIO_INPUT', reason ?? '录音内容为空。') };
        return;
      }
    }
    this.lastUsage = null;
    this.promptDone = false;
    const message = typeof input.message === 'string' ? input.message : '';
    let finalText: string | null = null;
    let promptError: string | null = null;
    let promptCode = 'E_ACP_PROMPT';
    // 流式增量累积：部分运行时（如 opencode）的 prompt 结果不带文本（仅 stopReason/usage），
    // COMPLETED 必须回吐累积文本而非结果信封，否则调用方会用信封覆盖已收到的增量。
    let streamedText = '';
    // 图片附件（扫描版教材页）随 prompt 直传模型；具原生读文件能力的通路走原生读文件，不经过这里。
    const images = promptImagesFromAttachments(input.attachments);
    // 活跃度超时（180s 空闲）＋总时长兜底（540s），兼容只认 timeoutMs 的旧桩。
    // 仅存在音频附件时构造完整 ContentBlock[]，纯文/图保持原调用形态以兼容已有桩。
    // Audio uses complete ACP blocks, which already include the prompt text.
    this.activePrompt = this.handle.prompt(hasAudio ? '' : message, {
      idleTimeoutMs: 180_000,
      maxDurationMs: 540_000,
      timeoutMs: 540_000,
      ...(hasAudio
        ? { blocks: promptBlocksFromInput(message, images, input.audioAttachments) }
        : images.length > 0 ? { images } : {}),
    });
    void this.activePrompt.then(
      (result) => {
        if (!result.ok) {
          promptCode = result.error.code ?? promptCode;
          promptError = promptCode==='E_TEXT_TOOLS' ? '本次请求不允许使用工具，结果已丢弃。' : promptCode.includes('TIMEOUT') ? '模型请求超时，未确认引擎已停止。' : '模型请求失败。';
        } else {
          const value = result.value as { text?: unknown; finalOutput?: unknown; stopReason?: unknown } | string | null | undefined;
          if (value && typeof value === 'object' && value.stopReason !== undefined && value.stopReason !== 'end_turn') {
            promptCode = 'E_ACP_INCOMPLETE';
            promptError = value.stopReason === 'cancelled' ? '引擎已取消请求。'
              : value.stopReason === 'refusal' ? '引擎拒绝了本次请求。'
              : value.stopReason === 'max_tokens' || value.stopReason === 'max_turn_requests'
                ? '请求达到引擎上限，回复不完整。' : '引擎未正常完成本次请求。';
          }
          finalText =
            typeof value === 'string' ? value
            : typeof value?.text === 'string' ? value.text
            : typeof value?.finalOutput === 'string' ? value.finalOutput
            : null;
        }
        this.notePromptDone();
      },
      (cause: unknown) => {
        promptError = '模型请求异常。';
        this.notePromptDone();
      },
    );
    for (;;) {
      if (this.stopping) return;
      await this.waitForActivity();
      if (this.stopping) return;
      let next: Record<string, unknown> | undefined;
      while (!this.stopping && (next = this.updates.shift())) {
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
      if (this.stopping) return;
      while (!this.stopping && (resolved = this.resolvedEvents.shift())) {
        yield resolved;
      }
      if (this.stopping) return;
      // prompt 完成后必须排空残留更新再退出，否则尾部增量丢失。
      if (this.promptDone && this.updates.length === 0 && this.approvals.length === 0 && this.resolvedEvents.length === 0) break;
    }
    if (promptError) {
      yield { type: 'ERROR', error: toBusinessError(promptCode, promptError) };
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

  /** Change the live session before taking the next message, including queue claims. */
  public async configureApproval(policy: string | undefined): Promise<Result<void, BusinessError>> {
    if (policy === undefined || permissionMode(policy) === this.approvalMode) return ok(undefined);
    if (this.activePrompt && !this.promptDone) return err(toBusinessError('E_ACP_BUSY', '请等待本轮结束后更改审批。'));
    const mode = permissionMode(policy);
    const revoked = await this.control({op:'setTrust', rules:[]});
    if (!revoked.ok) return revoked;
    if (!this.handle.localPermissionPolicy) {
      const changed = await this.control({op:'setPermissions',mode});
      if (!changed.ok) return changed;
    }
    this.approvalMode = mode;
    this.policy = new ApprovalPolicy(policy);
    return ok(undefined);
  }

  public describeControls() {
    const controls = this.handle.controls as {steering?: string; compact?: string|false; fork?: string|false; rewind?: string|false} | undefined;
    const modes = this.handle.modes as {availableModes?: {id:string}[]} | undefined;
    const commands = this.handle.availableCommands as {name:string}[] | undefined;
    const safe = (name:string) => typeof name === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(name);
    return { ...controls, modes: modes?.availableModes?.map(m => m.id).filter(safe) ?? [],
      commands: commands?.map(c => c.name).filter(safe) ?? [] };
  }

  public async forkAtTip(): Promise<Result<string, BusinessError>> {
    if (this.lifecycle?.ephemeral || !this.describeControls().fork || this.stopping || this.closing || this.handle.sessionId !== this.threadId || (this.activePrompt && !this.promptDone)) {
      return err(toBusinessError('E_ACP_UNSUPPORTED', '请在支持分支的持久会话中操作。'));
    }
    try {
      if (this.handle.forkSavedThread) {
        const branch = await this.handle.forkSavedThread();
        return branch.ok && branch.value && branch.value !== this.threadId
          ? ok(branch.value)
          : err(toBusinessError('E_ACP_FORK', '运行时未确认保存分支。'));
      }
      const child = await controlSession(this.handle as unknown as Parameters<typeof controlSession>[0], {op:'fork'});
      if (child.ok && child.value.sessionId && child.value.sessionId !== this.threadId) {
        const saved = await child.value.close();
        if (saved.ok) return ok(child.value.sessionId);
      }
    } catch { /* an unconfirmed branch cannot be switched to */ }
    return err(toBusinessError('E_ACP_FORK', '运行时未确认分支已保存，当前会话未切换。'));
  }

  public async control(command: Control, registeredTools: Registration[] = []) {
    if (this.stopping || this.closing || this.handle.sessionId !== this.threadId || !this.handle.controls) {
      return err(toBusinessError('E_ACP_UNSUPPORTED', '当前会话不支持这项操作。'));
    }
    try {
      const result = await controlSession(this.handle as unknown as Parameters<typeof controlSession>[0], command, {
        active: Boolean(this.activePrompt && !this.promptDone), registeredTools,
      });
      if (!result.ok) return err(toBusinessError('E_ACP_CONTROL', '运行时未确认本次操作。'));
      return ok(result.value);
    } catch {
      return err(toBusinessError('E_ACP_UNSUPPORTED', '当前会话无法执行这项操作，请查看 /agent。'));
    }
  }

  public async steer(message: string): Promise<Result<void, BusinessError>> {
    const result = await this.control({op:'steer', text:message});
    return result.ok ? ok(undefined) : result;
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

  private stopLocal(): Promise<boolean> {
    if (this.draining) return this.draining;
    this.stopping = true;
    this.cancelAllApprovals();
    this.updates.length = this.resolvedEvents.length = 0;
    this.wake();
    const drains = this.mcpTokens.splice(0).map(async token => this.mcpRevoke?.(token));
    return this.draining = Promise.allSettled(drains).then(results => results.every(r => r.status === 'fulfilled'));
  }

  public interrupt(): Promise<Result<void, BusinessError>> {
    return this.cancelling ??= this.cancelPrompt();
  }

  private async cancelPrompt(): Promise<Result<void, BusinessError>> {
    const prompt = this.activePrompt;
    this.stopLocal();
    if (!this.handle.cancel) return err(toBusinessError('E_ACP_UNSUPPORTED', '当前 ACP 会话不支持中断。'));
    if (!prompt || this.promptDone) return err(toBusinessError('E_TURN_NOT_ACTIVE', '没有正在运行的模型请求。'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const confirm = async (): Promise<Result<void, BusinessError>> => {
      const sent = await this.handle.cancel!();
      if (!sent.ok) return err(toBusinessError(sent.error.code ?? 'E_ACP_CANCEL', '引擎拒绝了中断请求。'));
      // ACP session/cancel is a notification. Only session/prompt carries the stop reason.
      const result = await prompt;
      if (result.ok && (result.value as { stopReason?: unknown } | null)?.stopReason === 'cancelled') {
        return ok(undefined);
      }
      return err(toBusinessError('E_ACP_CANCEL_UNCONFIRMED', '模型请求已结束，但未确认取消。'));
    };
    try {
      return await Promise.race([
        confirm(),
        new Promise<Result<void, BusinessError>>(resolve => {
          timer = setTimeout(() => resolve(err(toBusinessError('E_INTERRUPT_TIMEOUT', '等待引擎确认停止超时。'))), 5_000);
        }),
      ]);
    } catch {
      return err(toBusinessError('E_ACP_CANCEL', '未收到引擎停止确认。'));
    } finally {
      clearTimeout(timer);
    }
  }

  public close(options?: { preserveThread?: boolean }): Promise<Result<void, BusinessError>> {
    return this.closing ??= this.release(options?.preserveThread === true);
  }

  private async release(preserveThread: boolean): Promise<Result<void, BusinessError>> {
    const pending = this.activePrompt && !this.promptDone ? this.interrupt() : undefined;
    const drained = this.stopLocal();
    try {
      const stopped = await pending;
      let closed = !preserveThread && this.lifecycle?.ephemeral ? await this.handle.delete?.() : undefined;
      if (!closed || (!closed.ok && closed.error.code === 'ACP_UNSUPPORTED')) {
        closed = await this.handle.close?.();
      }
      if (stopped && !stopped.ok) return stopped;
      if (!closed) return err(toBusinessError('E_ACP_CLOSE_UNSUPPORTED', '当前引擎无法确认释放会话。'));
      if (!closed.ok && closed.error.code === 'ACP_UNSUPPORTED' && await this.lifecycle?.disconnectIfExclusive?.()) {
        return ok(undefined);
      }
      if (!closed.ok) return err(toBusinessError(closed.error.code ?? 'E_ACP_CLOSE', '引擎未确认释放会话。'));
      return ok(undefined);
    } catch {
      return err(toBusinessError('E_ACP_CLOSE', '释放引擎会话失败。'));
    } finally {
      const clean = await drained;
      this.lifecycle?.onClose?.();
      if (!clean) return err(toBusinessError('E_MCP_CLEANUP', '会话工具释放失败。'));
    }
  }
}

export class AcpAdapter implements AgentAdapter {
  static readonly promptImages = promptImagesFromAttachments;
  public readonly id = 'acp';
  public readonly name = 'ACP (multi-runtime)';

  private client: AcpClientLike | null = null;
  private readonly sessions = new Map<string, AcpAgentSession>();
  private connectedOnce = false;
  private connecting: Promise<AcpClientLike> | undefined;
  private readonly opening = new Set<string>();
  private openingCount = 0;
  private shutdownTask?: Promise<void>;

  get busy(): boolean {
    return this.openingCount !== 0 || [...this.sessions.values()].some(session => session.busy);
  }

  private checkOpen() {
    if (this.shutdownTask) throw toBusinessError('E_ACP_SHUTDOWN', '运行时已关闭。');
  }

  constructor(private readonly options: AcpAdapterOptions) {}

  private async connectOnce(): Promise<void> {
    this.checkOpen();
    if (!this.client) {
      throw toBusinessError('E_ACP_CONNECT', 'ACP 客户端未创建');
    }
    const connected = await this.client.connect();
    if (!connected.ok) {
      throw toBusinessError(connected.error.code ?? 'E_ACP_CONNECT', `ACP 连接失败：${connected.error.message}`);
    }
  }

  private ensureClient(): Promise<AcpClientLike> {
    return this.connecting ??= this.openClient().finally(() => { this.connecting = undefined; });
  }

  private async openClient(): Promise<AcpClientLike> {
    if (!this.client) {
      const client = await this.options.createClient({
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
      if (this.shutdownTask) {
        await client.disconnect('acp adapter shutdown');
        this.checkOpen();
      }
      this.client = client;
    }
    if (this.connectedOnce) return this.client;
    try {
      await this.connectOnce();
      this.connectedOnce = true;
    } catch (first) {
      this.checkOpen();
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
    const name = payload.mcpToolName;
    if (name !== undefined && !session.listMcpTokens().some(token => this.options.canRequestMcpTool?.(token, name))) {
      return Promise.resolve({ outcome: 'cancelled' });
    }
    return session.requestPermission(payload);
  }

  /** Apply only the selected model and an effort supported by its refreshed options. */
  static async configureSession(
    handle: AcpSessionHandleLike,
    selection: Pick<CreateSessionOptions, 'model' | 'effort'>,
    resolver: Pick<AcpAdapterOptions, 'describeConfigIds' | 'resolveThinkingModelId'>,
  ): Promise<void> {
    const { model, effort } = selection;
    let options = handle.configOptions;
    if (model) {
      const modelId = resolver.describeConfigIds?.(options).model ?? 'model';
      const applied = await handle.setConfigOption(modelId, model);
      if (!applied.ok) throw new BusinessError('E_ACP_MODEL', '运行时拒绝所选模型，请重新选择。', 'VALIDATION');
      options = (applied.value as { configOptions?: unknown } | null)?.configOptions ?? options;
    }
    if (!effort) return;
    const id = resolver.describeConfigIds ? resolver.describeConfigIds(options).effort : 'reasoning_effort';
    const setting = id ? { configId: id, value: effort } : resolver.resolveThinkingModelId?.(options, effort, model);
    if (!setting || !(await handle.setConfigOption(setting.configId, setting.value)).ok) {
      throw new BusinessError('E_ACP_EFFORT', '运行时不支持所选思考深度，请重新选择。', 'VALIDATION');
    }
  }

  public async createSession(sessionOptions: CreateSessionOptions): Promise<Result<AgentSession, BusinessError>> {
    const checkSetup = () => {
      this.checkOpen();
      if (sessionOptions.signal?.aborted) throw toBusinessError('E_TURN_STOPPING', '会话初始化已取消。');
    };
    const resume = sessionOptions.resumeThreadId;
    if (sessionOptions.taskToolsOnly && (!sessionOptions.ephemeral || resume ||
        sessionOptions.discoverTools || sessionOptions.codeMode!=='off' ||
        sessionOptions.approvalPolicy!=='on-request' || !sessionOptions.tools?.length)) {
      return err(toBusinessError('E_ACP_CONFIG','专用任务必须使用独立的受限会话。'));
    }
    const busy = () => err(toBusinessError('E_ACP_BUSY', '该引擎会话已由其他任务持有。'));
    if (resume && (this.opening.has(resume) || this.sessions.has(resume))) return busy();
    if (resume) this.opening.add(resume);
    this.openingCount++;
    let tokens: string[] = [];
    let unbound: AcpSessionHandleLike | undefined;
    try {
      checkSetup();
      const client = await this.ensureClient();
      checkSetup();
      const tools = sessionOptions.tools ?? [];
      const mcpServers = await this.options.buildMcpServers(tools, {
        userId: sessionOptions.userId,
        sessionId: sessionOptions.sessionId,
        codeMode: sessionOptions.codeMode,
        discoverTools: sessionOptions.discoverTools,
      });
      tokens = this.options.resolveMcpToken
        ? mcpServers.map(spec => this.options.resolveMcpToken!(spec)).filter((token): token is string => !!token)
        : [];
      const mcpHealth = mcpServers.length > 0 ? this.options.resolveMcpHealth?.(mcpServers[0]) : undefined;
      const gatewayCodemode = mcpServers.some(spec => this.options.isGatewayCodemodeActive?.(spec));
      const codeMode = gatewayCodemode || sessionOptions.discoverTools
        ? 'off'
        : sessionOptions.codeMode === 'off'
          ? 'off'
          : sessionOptions.codeMode === 'on' || tools.length > 0
            ? 'on'
            : undefined;
      checkSetup();
      const opened = await client.createSession({
        ...(client.selectsAtOpen && sessionOptions.signal ? {signal:sessionOptions.signal} : {}),
        ...(client.selectsAtOpen ? {selection: {
          ...(sessionOptions.model ? {model:sessionOptions.model} : {}),
          ...(sessionOptions.effort ? {effort:sessionOptions.effort} : {}),
          ephemeral: sessionOptions.ephemeral === true,
        }} : {}),
        ...(sessionOptions.resumeThreadId
          ? { resumeSessionId: sessionOptions.resumeThreadId, suppressReplayUpdates: true }
          : {}),
        ...(sessionOptions.restorePolicy ? { restorePolicy: sessionOptions.restorePolicy } : {}),
        ...(mcpHealth !== undefined ? { mcpHealth } : {}),
        ...(codeMode !== undefined ? { codeMode } : {}),
        mcpServers,
        ...(sessionOptions.approvalPolicy ? {permissionMode: permissionMode(sessionOptions.approvalPolicy)} : {}),
      });
      if (!opened.ok) {
        return err(toBusinessError(opened.error.code ?? 'E_ACP_SESSION', `ACP 会话建立失败：${opened.error.message}`));
      }
      const handle = opened.value;
      if (this.sessions.has(handle.sessionId)) {
        if (client.selectsAtOpen) unbound = handle;
        return busy();
      }
      unbound = handle;
      checkSetup();
      if (sessionOptions.restorePolicy === 'restore-only' &&
          (!resume || handle.sessionId !== resume || handle.openReport?.sessionRestored !== true)) {
        return err(toBusinessError('E_ACP_RESTORE_UNCONFIRMED', '运行时未确认恢复原会话，未发送模型请求。'));
      }
      const setupWarnings: string[] = [];
      if (sessionOptions.resumeThreadId && handle.openReport?.sessionRestored === false) {
        setupWarnings.push('原会话恢复失败，已自动新建会话（历史上下文未延续）');
      }
      if (tools.length > 0 && handle.openReport?.mcpStatus === 'not_accepted') {
        setupWarnings.push('当前运行时未接受会话 MCP 工具挂载，工具调用可能不可用');
      }
      if (mcpServers.length) await this.options.waitForMcpDiscovery?.(mcpServers[0],sessionOptions.signal);
      if (!client.selectsAtOpen) await AcpAdapter.configureSession(handle, sessionOptions, this.options);
      checkSetup();
      const session = new AcpAgentSession(
        sessionOptions.sessionId,
        handle.sessionId,
        handle,
        tools.map(tool => ({ name: tool.name, businessName: tool.name, description: tool.description, inputSchema: {} })),
        sessionOptions.approvalPolicy,
        this.options.revokeMcpServer,
        {
          ephemeral: Boolean(sessionOptions.ephemeral),
          taskToolsOnly: sessionOptions.taskToolsOnly === true,
          // Single-session transports may only own a process, without session/close.
          // Detach before awaiting disconnect so a new opener cannot acquire the old client.
          disconnectIfExclusive: async (): Promise<boolean> => {
            if (this.client !== client || this.openingCount || this.sessions.size !== 1 ||
                this.sessions.get(handle.sessionId) !== session) return false;
            this.client = null;
            this.connectedOnce = false;
            await client.disconnect('last session does not support session/close');
            return true;
          },
          onClose: () => {
            if (this.sessions.get(handle.sessionId) === session) this.sessions.delete(handle.sessionId);
          },
        },
      );
      session.attachMcpTokens(tokens);
      tokens = [];
      unbound = undefined;
      session.noteSetupWarnings(setupWarnings);
      this.sessions.set(handle.sessionId, session);
      return ok(session);
    } catch (cause) {
      return err(cause instanceof BusinessError ? cause : toBusinessError('E_ACP_SESSION', 'ACP 会话创建异常。'));
    } finally {
      if (resume) this.opening.delete(resume);
      // A cancelled opener still owns its temporary handle and MCP tokens.
      // Await both, even if one release fails, before confirming cancellation.
      const [closed, ...revoked] = await Promise.allSettled([
        (async () => unbound?.close?.())(),
        ...tokens.map(async token => this.options.revokeMcpServer?.(token)),
      ] as const);
      this.openingCount--;
      if (closed.status === 'rejected' || closed.value?.ok === false) {
        return err(toBusinessError('E_ACP_CLOSE', '未确认释放尚未接入的引擎会话。'));
      }
      if (revoked.some(result => result.status === 'rejected')) {
        return err(toBusinessError('E_MCP_CLEANUP', '未确认撤销会话工具。'));
      }
    }
  }

  public async resumeSession(): Promise<Result<AgentSession, BusinessError>> {
    return err(toBusinessError('E_ACP_UNSUPPORTED', '暂不支持无参 resumeSession（显式拒绝）'));
  }

  /** 关闭底层客户端，保留共享会话的释放回执。 */
  public shutdown(reason = 'acp adapter shutdown', timeoutMs = 5_000): Promise<void> {
    return this.shutdownTask ??= Promise.resolve().then(async () => {
      const failed = new Set<string>();
      const wait = async (work: Promise<unknown>, stage: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([work, new Promise<never>((_, reject) => {
            timer = setTimeout(reject, timeoutMs);
          })]);
        } catch {
          failed.add(stage);
        } finally {
          clearTimeout(timer);
        }
      };
      await wait(Promise.all([...this.sessions.values()].map(async session => {
        const closed = await session.close();
        if (!closed.ok) failed.add('sessions');
      })), 'sessions');
      this.sessions.clear();
      const client = this.client;
      this.client = null;
      this.connectedOnce = false;
      if (client) await wait(Promise.resolve().then(() => client.disconnect(reason)), 'client');
      if (failed.size) throw toBusinessError('E_ACP_CLOSE', '未确认释放 ACP 资源（' + [...failed].join('、') + '）。');
    });
  }
}
