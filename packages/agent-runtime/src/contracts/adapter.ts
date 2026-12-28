import type { AgentSession } from './session.js';
import type { ToolDefinition } from '@lexdistill/tool-core';
import type { Result, BusinessError } from '@lexdistill/shared';

export interface CreateSessionOptions {
  /** Stops setup before any user message is sent. A live prompt uses interrupt(). */
  signal?: AbortSignal;
  /** Internal, unattended job. Only this ephemeral session's verified MCP tools may run. */
  taskToolsOnly?: true;
  /** Preflight estimate for one isolated page group, including transport overhead. */
  imageInput?: {bytes:number;images:number};
  sessionId: string;
  userId: string;
  systemPrompt?: string;
  tools?: ToolDefinition[];
  /** 可选：覆盖本轮 / 本会话模型（引擎建会话 model 字段） */
  model?: string;
  /** 可选：思考深度（ACP session/set_config_option.reasoning_effort；其他通路沿用 turn 透传） */
  effort?: string;
  /** 可选：建会话审批策略（never / on-request / untrusted） */
  approvalPolicy?: string;
  /** 恢复已有引擎会话（resume），而非新建 */
  resumeThreadId?: string;
  /** 恢复策略：默认允许失败回退新建（restore-or-create）；严格模式传 restore-only */
  restorePolicy?: 'restore-or-create' | 'restore-only' | undefined;
  /** 会话级 Code Mode（'auto' 按工具阈值由网关按需启用；'on'/'off' 显式覆盖） */
  discoverTools?: boolean | undefined;
  codeMode?: 'auto' | 'on' | 'off' | undefined;
  /** false=落盘持久化；默认 true（临时） */
  ephemeral?: boolean;
}

export interface AgentAdapter {
  readonly id: string;
  readonly name: string;

  /**
   * 图片输入能力查询（可选；缺席 = 不支持）。
   * Gateway 在发送带 attachments 的 Turn 前必须查询：不支持时明确拒绝
   * （E_AGENT_CAPABILITY），禁止静默丢图或退化成纯文本。
   */
  supportsImageInput?(): boolean;
  /** Native file/command reading, without binary PDF message attachments. */
  supportsLocalFileInput?(): boolean;

  createSession(
    options: CreateSessionOptions
  ): Promise<Result<AgentSession, BusinessError>>;

  resumeSession(
    sessionId: string
  ): Promise<Result<AgentSession, BusinessError>>;
}
