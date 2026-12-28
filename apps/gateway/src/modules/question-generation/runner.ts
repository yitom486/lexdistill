import { BusinessError, err, isOk, ok } from '@lexdistill/shared';
import type { ToolDefinition, ToolRegistry } from '@lexdistill/tool-core';
import { resolveAgentFirstMessage, type AgentAdapter, type AgentSession, type ExternalToolExecutor } from '@lexdistill/agent-runtime';
import type { GenerationBinding, GenerationBlueprint, GenerationConfig, GenerationRunLimits } from '@lexdistill/protocol';
import { GENERATION_TOOL_NAMES, createQuestionGenerationTools } from './tools.js';
import type { GenerationAudioRenderer, QuestionGenerationRepository } from './ports.js';
import { assertBlueprintFitsConfig, verifyPaperMeetsBlueprint } from './blueprint.js';
import { buildGenerationSystemPrompt } from './system-prompt.js';
import type { GenerationTaskService } from './service.js';
import type { TelemetryRuntime } from '../../infrastructure/telemetry/otel-runtime.js';

export interface GenerationRunRequest {
  userId: string;
  taskId: string;
  objective?: string | undefined;
  /**
   * 运行适配器（池实例，不关闭）＋克隆注册表。
   * 按次克隆唯一名工具并注册（桥按名执行），scope/额度仍走闭包，用完注销。
   */
  acp: { adapter: AgentAdapter; toolRegistry: ToolRegistry };
  signal?: AbortSignal | undefined;
  telemetry?: TelemetryRuntime | undefined;
}

export interface GenerationRunResult {
  status: 'COMPLETED';
  paperId: string;
  toolCalls: number;
  failedCalls: number;
  durationMs: number;
}

const ALLOWED = new Set<string>(GENERATION_TOOL_NAMES);

/**
 * P1 专用出题运行闭环。
 * - 每任务一个运行所有者（经 GenerationTaskService 守卫），只注入六个专用工具；
 * - 任务身份、冻结配置（含模型）、额度、取消与成功条件由后端保证，不靠提示词；
 * - 完成由数据库资产 + 蓝图核对决定，模型自称完成不算成功。
 *
 * 每轮独立挂载六个工具，由 MCP 桥提供实际账号与会话。
 * 任务会话只放行已发现的本轮工具。关闭时撤权并等待模型退出。
 */
export async function runGenerationTask(
  service: GenerationTaskService,
  repository: QuestionGenerationRepository,
  audio: GenerationAudioRenderer | undefined,
  request: GenerationRunRequest,
): Promise<GenerationRunResult> {
  if (!request.telemetry) {
    return runGenerationTaskInner(service, repository, audio, request);
  }
  return request.telemetry.withSpan(
    'ai.question_generation',
    {
      attributes: {
        'user.id': request.userId,
        'generation.task_id': request.taskId,
      },
    },
    () => runGenerationTaskInner(service, repository, audio, request),
  );
}

async function runGenerationTaskInner(
  service: GenerationTaskService,
  repository: QuestionGenerationRepository,
  audio: GenerationAudioRenderer | undefined,
  request: GenerationRunRequest,
): Promise<GenerationRunResult> {
  const startedAt = Date.now();
  if (request.signal?.aborted) {
    throw new BusinessError('E_GENERATION_CANCELLED', '出题任务已取消', 'TOOL_EXECUTION');
  }
  // Validate the owner before claiming the run. A desktop read may complete after an abort.
  const native = service.native(request.userId);
  const snapshot = native
    ? await native.task(request.taskId, 'start')
    : repository.describeTask(request.userId, request.taskId);
  if (request.signal?.aborted) {
    throw new BusinessError('E_GENERATION_CANCELLED', '出题任务已取消', 'TOOL_EXECUTION');
  }
  const taskAbort = new AbortController();
  if (!service.tryAcquireOwner(request.taskId, taskAbort)) {
    throw new BusinessError('E_GENERATION_BUSY', '该出题任务正在运行或退出', 'TOOL_EXECUTION');
  }
  const onExternalAbort = () => taskAbort.abort();
  request.signal?.addEventListener('abort', onExternalAbort, { once: true });
  let toolHandle: ReturnType<typeof createQuestionGenerationTools> | undefined;
  let activeSession: AgentSession | undefined;
  let interrupted: Promise<boolean> | undefined;
  let completed = false;
  let cleanupError: BusinessError | undefined;
  let toolCalls = 0;
  let failedCalls = 0;
  let terminalError: BusinessError | undefined;
  // ACP 按次克隆（函数作用域：finally 注销需要跨 try 可见）。
  const runAliases = new Map<string, string>();
  const runClones: ToolDefinition[] = [];
  // 运行预算覆盖完整生命周期：计时器在占用所有者后立即启动，
  // 覆盖工具创建、会话建立与模型运行全程。
  const deadline = setTimeout(() => taskAbort.abort(), snapshot.runLimits.maxDurationMs);
  try {
    if (snapshot.status !== 'ACTIVE') throw new BusinessError('E_GENERATION_INACTIVE', '任务已结束，不能继续运行', 'VALIDATION');
    if (snapshot.isExpired) throw new BusinessError('E_GENERATION_INACTIVE', '任务已过期，不能继续运行', 'VALIDATION');
    const binding: GenerationBinding = snapshot.binding;
    const config: GenerationConfig = snapshot.config;
    const blueprint: GenerationBlueprint | null = snapshot.blueprint;
    const runLimits: GenerationRunLimits = snapshot.runLimits;
    if (blueprint) assertBlueprintFitsConfig(config, blueprint);

    toolHandle = createQuestionGenerationTools({ repository, ...(native?{finish:native.finish}:{}), ...(audio ? { audio } : {}) },
      binding, config, snapshot.expiresAt,
      { ...(blueprint ? { blueprint } : {}), runLimits, ...(snapshot.objective ? { objective: snapshot.objective } : {}) });

    const registryNames = toolHandle.registry.list().map(t => t.name).sort();
    if (JSON.stringify(registryNames) !== JSON.stringify([...GENERATION_TOOL_NAMES].sort())) {
      throw new BusinessError('E_GENERATION_SCOPE', '专用工具集必须且只能是六个 generation 工具', 'SECURITY');
    }
    const storedObjective = snapshot.objective?.trim() || request.objective?.trim() || '';
    const systemPrompt = buildGenerationSystemPrompt({
      hostConfigJson: toolHandle.dynamicPrompt(),
      ...(storedObjective ? { objective: storedObjective } : {}),
    });

    const expectedEngineSession = `gen:${binding.taskId}`;
    const failTerminal = (error: BusinessError): never => {
      terminalError ??= error;
      // 预算耗尽即终止模型会话，不让模型在超限后继续调用。
      taskAbort.abort();
      throw error;
    };
    const executeTool: ExternalToolExecutor = async (toolName, input, ctx) => {
      if (taskAbort.signal.aborted) throw new BusinessError('E_GENERATION_CANCELLED', '出题任务已取消', 'TOOL_EXECUTION');
      if (ctx.userId !== binding.userId || ctx.sessionId !== expectedEngineSession) throw new BusinessError('E_GENERATION_SCOPE', '工具调用不属于当前任务会话', 'SECURITY');
      if (!ALLOWED.has(toolName)) throw new BusinessError('E_TOOL_NOT_FOUND', `未声明的工具[${toolName}]已拒绝`, 'SECURITY');
      if (toolCalls >= runLimits.maxModelRounds) failTerminal(new BusinessError('E_GENERATION_QUOTA', '模型调用轮次已用完，已终止模型会话', 'TOOL_EXECUTION'));
      toolCalls++;
      const result = await toolHandle!.registry.execute(toolName, input, binding);
      if (!isOk(result)) {
        failedCalls++;
        if (failedCalls > runLimits.maxRepairAttempts) failTerminal(new BusinessError('E_GENERATION_QUOTA', '工具失败修复次数已用完，已终止模型会话', 'TOOL_EXECUTION'));
        throw result.error;
      }
      return result.value;
    };

    const adapter = request.acp.adapter;
    // 按次克隆唯一名工具并注册（MCP 桥按名走注册表执行，无视传入实例），
    // 调用方账号与会话由 MCP 桥传入，按任务核对身份、额度与工具范围。
    const runTag = crypto.randomUUID();
    for (const tool of toolHandle.registry.list()) {
      const cloneName = `${tool.name}.${runTag}`;
      runAliases.set(tool.name, cloneName);
      const original = tool.name;
      runClones.push({
        name: cloneName,
        description: tool.description,
        location: tool.location,
        permission: tool.permission,
        schema: tool.schema,
        execute: async (raw: unknown, ctx: { userId: string; sessionId: string }) => {
          try {
            return ok(await executeTool(original, raw as Record<string, unknown>, { ...ctx, turnId: binding.turnId }));
          } catch (cause) {
            return err(cause instanceof BusinessError ? cause : new BusinessError('E_GENERATION_FAILED', '出题工具执行失败', 'TOOL_EXECUTION'));
          }
        },
      });
    }
    for (const clone of runClones) request.acp.toolRegistry.register(clone);
    const rewriteToolNames = (text: string): string => {
      let out = text;
      for (const [original, clone] of runAliases) out = out.split(original).join(clone);
      return out;
    };
    const sessionRes = await adapter.createSession({
      sessionId: expectedEngineSession,
      userId: binding.userId,
      systemPrompt: rewriteToolNames(systemPrompt),
      signal: taskAbort.signal,
      tools: runClones,
      // 冻结模型：以任务配置为准，不接受调用方覆盖，避免记录与实际运行不一致。
      model: config.modelId,
      taskToolsOnly: true, codeMode: 'off', approvalPolicy: 'on-request', ephemeral: true,
    });
    if (!isOk(sessionRes)) {
      if (['E_ACP_CLOSE', 'E_MCP_CLEANUP'].includes(sessionRes.error.code)) cleanupError = sessionRes.error;
      if (taskAbort.signal.aborted && sessionRes.error.code === 'E_ACP_CANCELLED') {
        throw new BusinessError('E_GENERATION_CANCELLED', '会话创建期间已取消出题', 'TOOL_EXECUTION');
      }
      throw sessionRes.error;
    }
    activeSession = sessionRes.value;
    const specs = activeSession.toolSpecs ?? [];
    if (specs.length > 0) {
      const expected = new Set(runAliases.values());
      const declared = new Set(specs.map(s => s.businessName ?? s.name));
      for (const name of declared) {
        if (!expected.has(name)) {
          throw new BusinessError('E_GENERATION_SCOPE', '适配器上报了专用工具之外的原生能力，已拒绝运行', 'SECURITY');
        }
      }
    }

    const onAbortInterrupt = () => {
      interrupted ??= sessionRes.value.interrupt()
        .then(result => result.ok || result.error.code === 'E_TURN_NOT_ACTIVE')
        .catch(() => false);
      // 取消立即传导到工具侧（含听力音频）：不等模型回话，先中止底层 TTS 并收尾。
      void toolHandle?.dispose().catch(() => undefined);
    };
    taskAbort.signal.addEventListener('abort', onAbortInterrupt, { once: true });
    try {
      if (taskAbort.signal.aborted) {
        onAbortInterrupt();
        throw new BusinessError('E_GENERATION_CANCELLED', '会话创建期间已取消出题', 'TOOL_EXECUTION');
      }
      const baseMessage = (storedObjective || '按冻结配置完成出题：先读配置与授权教材，按需提交题目、生成听力音频并组装试卷。只汇报真实工具回执。').slice(0, 2000);
      // 身份随首消息前置，并声明本轮工具名映射（含义与规则不变）。
      const message = resolveAgentFirstMessage(activeSession, rewriteToolNames(systemPrompt),
        `${baseMessage}\n本轮工具名映射：${[...runAliases].map(([original, clone]) => `${original}→${clone}`).join('，')}。`);
      let sawError: BusinessError | undefined;
      for await (const event of activeSession.send({ message })) {
        if (event.type === 'APPROVAL_REQUESTED') {
          // 专用出题会话不放行任何审批动作：直接拒绝，不打扰用户、不挂起等待。
          await activeSession.submitApproval(event.approvalId, 'decline').catch(() => undefined);
          continue;
        }
        if (taskAbort.signal.aborted) break;
        if (event.type === 'ERROR') { sawError = event.error; break; }
        if (event.type === 'COMPLETED') break;
      }
      if (terminalError) throw terminalError;
      if (taskAbort.signal.aborted) throw new BusinessError('E_GENERATION_CANCELLED', '出题任务已取消或超时', 'TOOL_EXECUTION');
      if (sawError) throw sawError;

      // 成功由数据库资产决定，不由模型结论决定。
      const papers = repository.listTaskPapers(request.userId, request.taskId);
      if (papers.length === 0) throw new BusinessError('E_GENERATION_INCOMPLETE', '模型未保存任何试卷，不能视为成功', 'TOOL_EXECUTION');
      const latest = papers[papers.length - 1]!;
      const detail = repository.readTaskPaper(request.userId, request.taskId, latest.paperId);
      if (detail.items.length === 0) throw new BusinessError('E_GENERATION_INCOMPLETE', '最终试卷为空，不能视为成功', 'TOOL_EXECUTION');
      if (blueprint) verifyPaperMeetsBlueprint(detail, blueprint);
      // 听力必须已有可用音频（组装时已强制，这里显式复核，避免部分成功伪装完整）。
      const finalTask = await service.snapshot(request.userId, request.taskId);
      const readyAudio = new Set(finalTask.audio.map(a => a.materialId));
      for (const item of detail.items) {
        if (item.category === 'LISTENING' && (!item.materialId || !readyAudio.has(item.materialId))) {
          throw new BusinessError('E_GENERATION_INCOMPLETE', '听力题缺少可用音频，不能视为成功', 'TOOL_EXECUTION');
        }
      }
      if (taskAbort.signal.aborted) throw new BusinessError('E_GENERATION_CANCELLED', '出题任务已取消或超时', 'TOOL_EXECUTION');
      await toolHandle.dispose('COMPLETED');
      completed = true;
      return { status: 'COMPLETED', paperId: latest.paperId, toolCalls, failedCalls, durationMs: Date.now() - startedAt };
    } finally {
      taskAbort.signal.removeEventListener('abort', onAbortInterrupt);
    }
  } catch (error) {
    try { await toolHandle?.dispose(); } catch { /* 收尾失败不掩盖原错 */ }
    // 预算耗尽触发的终止按原配额错误报告，不掩盖为普通取消。
    if (terminalError) throw terminalError;
    throw error instanceof BusinessError ? error : new BusinessError('E_GENERATION_FAILED', '出题运行失败', 'TOOL_EXECUTION');
  } finally {
    clearTimeout(deadline);
    request.signal?.removeEventListener('abort', onExternalAbort);
    for (const clone of runClones) request.acp.toolRegistry.unregister(clone.name);
    if (activeSession) {
      const confirmed = !interrupted || await interrupted;
      const closed = await activeSession.close().catch(() => undefined);
      if (!confirmed || !closed?.ok) {
        cleanupError = new BusinessError('E_ACP_CLOSE', completed
          ? '试卷已保存，模型会话释放未确认，请先查看试卷，避免重复出题。'
          : '出题会话停止或释放未确认，请先核对任务状态。', 'AGENT_RUNTIME');
      }
    }
    service.releaseOwner(request.taskId, cleanupError);
    if (cleanupError) throw cleanupError;
  }
}
