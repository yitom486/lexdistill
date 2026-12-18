import {
  type WsEnvelope,
  WsEventTypes,
} from '@lexdistill/protocol';
import {
  audioBlockReason,
  ok,
  err,
  type Result,
  BusinessError,
  generateId,
  isOk,
  normalizeTrackLanguage,
} from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import type { ContextSnapshot } from '@lexdistill/agent-runtime';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
import { sanitizeSnapshotReading } from '../context/context-builder.js';
import type { ToolDefinition } from '@lexdistill/tool-core';
import type { AgentLane } from '../session/session-manager.js';
import { resolveSessionTools, resolveTaskTools } from '../router/tool-catalog.js';
import { runtimeSupportsSessionTools, resolveAgentRuntimeId } from '../router/runtime-catalog.js';
import { checkProvenOptions } from '../router/model-effort-guard.js';
import { needsSessionToolUpgrade, resolveResumeThreadId } from '../router/session-tools.js';
import { buildTurnExecutionSummary, formatAgentLocalFallbackNote } from '../turn-summary-builder.js';

import { coachControl } from './coach-controls.js';
import { decodeCoachAudio } from './coach-audio.js';
import { parseQuestion, questionPrompt, tutorTools } from '../context/question-turns.js';
import { streamAgent } from './agent-stream.js';
import type { ActiveTurn } from '../session/active-turns.js';

function resolveAgentLane(
  intent: string,
  explicit?: string | null
): AgentLane {
  if (explicit === 'coach' || explicit === 'learning') return explicit;
  // 聊天界面专用；出题/批改/题目讲解走 learning，与 coach thread 隔离
  if (intent === 'FREE_COACH') return 'coach';
  return 'learning';
}

export async function handleTurnSend(
  server: GatewayServer,
  envelope: WsEnvelope,
  emit?: (env: WsEnvelope) => void
): Promise<Result<WsEnvelope, BusinessError>> {
  const input = envelope.payload as { intent?: string; contextSnapshot?: Partial<ContextSnapshot>; agentOptions?: { lane?: string } };
  const lane = resolveAgentLane(input?.intent || input?.contextSnapshot?.userIntentHint || 'EXPLAIN', input?.agentOptions?.lane);
  const run = () => server.activeTurns.run(envelope, lane, emit,
    (turn, publish) => handleTurnSendInner(turn, server, envelope, publish));
  return server.sessionToolBridge.traceTurn(envelope.sessionId + ':' + lane, run);
}

async function handleTurnSendInner(
  turn: ActiveTurn,
  server: GatewayServer,
  envelope: WsEnvelope,
  emit?: (env: WsEnvelope) => void
): Promise<Result<WsEnvelope, BusinessError>> {
  const payload = (envelope.payload ?? {}) as {
    input: string;
    audio?: unknown;
    userId?: string;
    intent?: string;
    contextSnapshot?: Partial<ContextSnapshot>;
    agentOptions?: {
      model?: string;
      effort?: string;
      approvalPolicy?: string;
      threadId?: string;
      ephemeral?: boolean;
      /** 显式工具 allowlist（业务名）：固定任务直接采用，不走关键词正则 */
      tools?: string[];
      /** 固定任务 id（命中中央目录 TASK_TOOL_PRESETS 直接采用；未知 id 回退 tools/提示词） */
      task?: string;
      vocabularyTarget?: unknown;
      /** Agent 运行时 id（网关按 runtime 选池适配器；缺席走默认 codex-native） */
      runtimeId?: string;
      /** coach=聊天；learning=出题/批改/题目导师 */
      lane?: string;
    };
  };
  if (payload.audio !== undefined && (turn.lane !== 'coach' || payload.intent !== 'FREE_COACH' ||
      payload.agentOptions?.task !== undefined || payload.agentOptions?.tools !== undefined)) {
    return err(new BusinessError('E_AUDIO_SCOPE', '录音仅用于导师对话。', 'VALIDATION'));
  }
  const audio = payload.audio === undefined ? undefined : decodeCoachAudio(payload.audio);
  const connected = server.sessionManager.getSession(envelope.sessionId);
  if (connected.ok && payload.userId && connected.value.userId !== payload.userId) {
    return err(new BusinessError('E_SESSION_OWNER', '当前学习账户与连接不一致，请重新连接。', 'VALIDATION'));
  }
  const userId = connected.ok ? connected.value.userId : payload.userId || 'student_web_01';
  const text = String(payload.input || '').trim();
  const userPrompt = audio ? '【原音】' + (text || '请听这段录音并用中文回应，听不清时请说明。') : text;
  const preferredModel =
    typeof payload.agentOptions?.model === 'string' && payload.agentOptions.model.trim()
      ? payload.agentOptions.model.trim()
      : undefined;
  const preferredEffort =
    typeof payload.agentOptions?.effort === 'string' && payload.agentOptions.effort.trim()
      ? payload.agentOptions.effort.trim()
      : undefined;
  const preferredApproval =
    typeof payload.agentOptions?.approvalPolicy === 'string' &&
    payload.agentOptions.approvalPolicy.trim()
      ? payload.agentOptions.approvalPolicy.trim()
      : undefined;
  const preferredThreadId =
    typeof payload.agentOptions?.threadId === 'string' &&
    payload.agentOptions.threadId.trim()
      ? payload.agentOptions.threadId.trim()
      : undefined;
  const requestedRuntimeId =
    typeof payload.agentOptions?.runtimeId === 'string' &&
    payload.agentOptions.runtimeId.trim()
      ? payload.agentOptions.runtimeId.trim()
      : undefined;
  // 全回合一律走 ACP 池：运行时 id 由池归一，缺席即 codex-native。
  const runtimeId = resolveAgentRuntimeId(requestedRuntimeId);
  const mismatch = () => err(new BusinessError('E_SESSION_OWNER', '无法确认原会话归属，请重新选择对话。', 'VALIDATION'));
  const wantedAdapter = 'acp' as const;
  const preferPersistent =
    payload.agentOptions?.ephemeral === false
      ? true
      : payload.agentOptions?.ephemeral === true
        ? false
        : undefined;

  // 1. 组装不可变学情快照
  const rawSnapshot = await server.contextBuilder.buildTurnSnapshot(
    userId,
    server.learnerRepo,
    payload.contextSnapshot
  );
  // P3-3 阅读消毒：截断超长文本，不可见归属丢弃整个 focus，turn 继续。
  const snapshot = await sanitizeSnapshotReading(server.learnerRepo, userId, rawSnapshot);

  // 2. 发出回合启动通知
  const intent = payload.intent || snapshot.userIntentHint || 'EXPLAIN';
  turn.check();
  const agentLane = turn.lane;

  const track = normalizeTrackLanguage(snapshot.targetLanguage);
  // Only after visibility checks. The tutor validates its own longer fields separately.
  const question = agentLane === 'learning' && intent === 'EXPLAIN' &&
    !payload.agentOptions?.task && snapshot.focus?.kind === 'QUESTION' ? parseQuestion(rawSnapshot.focus) : undefined;
  if (agentLane === 'learning' && snapshot.ui?.openTutor && intent === 'EXPLAIN' && !question) {
    return err(new BusinessError('E_QUESTION_CONTEXT', '无法读取当前题目，请重新打开本题追问。', 'VALIDATION'));
  }
  const topic = question ? JSON.stringify([track, question.questionType ?? question.skillTag]) : undefined;
  const historyLane = topic ? 'tutor:' + topic : agentLane;
  const owns = (id: string) => server.acpLedger.owns(id, userId, historyLane, runtimeId);
  if (preferredThreadId && !owns(preferredThreadId)) return mismatch();
  if (agentLane === 'coach' && intent === 'FREE_COACH' && !audio && /^\/agent(?:\s|$)/.test(text)) {
    if (!connected.ok || payload.agentOptions?.task) return mismatch();
    return coachControl(server, envelope.sessionId, preferredThreadId, text);
  }
  const startEnvelope: WsEnvelope = {
    version: '1.0',
    id: generateId('turn'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_START,
    payload: { intent, focus: snapshot.focus, lane: agentLane },
    timestamp: Date.now(),
  };
  if (emit) emit(startEnvelope);

  turn.check();
  // P3-C：记录回合起始时间，供执行摘要计算耗时
  const turnStartedAt = Date.now();

  let reply = '';
  let toolResults: unknown = undefined;
  let replySource: 'agent' | 'local' = 'local';
  let agentThreadId: string | undefined;
  let agentFailureMessage: string | undefined;
  // P3-C：保留 Agent 失败的结构化业务错误，供执行摘要翻译为用户友好状态（不泄漏栈）
  let agentFailureError: BusinessError | undefined;
  // 请求的工具缺注册表实现时记名：回执透出，前端可直接提示用户重启网关，不让模型背锅。
  let toolWarnings: string[] = [];
  // ACP 上下文用量（send 循环内采集，会话对象出作用域后回执仍可用）。
  let turnContextUsage: { used: number; size: number } | null = null;
  // ACP 新会话首轮身份前置（session/new 无 systemPrompt 字段，身份只能随首条消息下达）。
  let isNewAcpConversation = false;


  // 所有在线回合一律直达 ACP 主通路（ResponsesAdapter / lite 旁路已退役）。
  let streamedFromAgent = false;
  let agentFailHint = '';
  // 固定任务显式工具集优先（task 命中中央目录 > 自带 tools 字面量）；未声明走中央目录的意图+提示词子集（只在建新会话时生效）。
  const preferredTools = Array.isArray(payload.agentOptions?.tools)
    ? payload.agentOptions.tools.filter((name): name is string => typeof name === 'string' && name.length > 0)
    : [];
  const fixedTaskId =
    typeof payload.agentOptions?.task === 'string' ? payload.agentOptions.task : undefined;
  const fixedTaskTools = resolveTaskTools(fixedTaskId);
  const requestedTools = fixedTaskTools ?? preferredTools;
  // 意图感知 Tool 子集（READ 按意图、WRITE 须明示；只在建新会话时生效）
  const standardNames = requestedTools.length > 0 ? requestedTools : resolveSessionTools({
    ...(typeof intent === 'string' ? { intent } : {}),
    userPrompt,
  });
  const resolvedNames = question ? [...tutorTools] : standardNames.filter(name => !tutorTools.some(tool => tool === name));
  const dropped = resolvedNames.filter((name) => !server.toolRegistry.get(name));
  if (dropped.length > 0) {
    toolWarnings = [...dropped];
    console.warn(`[turn-tools] 注册表缺失请求工具（已丢弃，网关构建过期请重启到最新）: ${dropped.join(', ')}`);
  }
  const learningTools = resolvedNames
    .map((name) => server.toolRegistry.get(name))
    .filter((tool): tool is ToolDefinition => Boolean(tool));
  // 缺工具与运行时门禁均为纯本地判定，一律在探针之前：被拦的回合不拉探针子进程、不建会话。
  if (requestedTools.length > 0 && learningTools.length === 0) {
    reply = `当前网关缺少任务所需工具（${requestedTools.join('、')}），请把网关更新到最新构建后重启，再重发一次。`;
    agentFailureError = new BusinessError('E_AGENT_TOOLS_MISSING', reply, 'AGENT_RUNTIME');
  }
  // 固定工具任务运行时门禁：任务要求模型经会话 MCP 调回网关工具并多轮协作；
  // 未验证的运行时（如 agy）实测无视 MCP、空转内置工具至 session/prompt 超时。
  // 直接 fail-fast 明示切换，不探针、不建会话、不烧模型轮次。
  if (!reply && fixedTaskTools && fixedTaskTools.length > 0
    && !runtimeSupportsSessionTools(runtimeId)) {
    const shownRuntime = requestedRuntimeId || '默认';
    reply = `当前运行时（${shownRuntime}）尚未通过词汇 AI 讲解所需的工具调用验证。可手动选择 ChatGPT 或 OpenCode 后重试。本次未发送模型请求。`;
    agentFailureError = new BusinessError('E_RUNTIME_TOOLS_UNSUPPORTED', reply, 'AGENT_RUNTIME');
  }
  // ACP 模型/思考深度校验（网关唯一口径，见 model-effort-guard；变体档只对探针时刻模型背书）。
  // 只在继续真实建会话时探针；已被 fail-fast 的回合不拉子进程。
  if (!reply && (preferredModel || preferredEffort)) {
    // 按模型级联验证：档位表随模型变，用目标模型的档位表证伪才准确。
    const proven = await server.acpAdapterPool.getRuntimeOptions(
      runtimeId,
      preferredModel ? { model: preferredModel } : undefined,
    );
    const checked = checkProvenOptions(proven, preferredModel, preferredEffort);
    if (checked.dropModel || checked.dropEffort) {
      return err(new BusinessError('E_ACP_CONFIG', checked.warnings.join('。'), 'VALIDATION'));
    }
  }
  // 按 lane 复用会话（coach 与 learning 互不共享；单适配器，无跨协议切换）。
  turn.check();
  let agentSession =
    server.sessionManager.getAgentSession(envelope.sessionId, agentLane) ?? null;

  // 固定任务升级：复用会话缺本轮解析集即关旧建新；升级必换线程
  //（续接旧线程工具不变，换会话不换线程等于没升）。
  let resumeThreadId = resolveResumeThreadId(preferredThreadId, requestedTools);
  const selection = JSON.stringify([runtimeId, preferredModel, preferredEffort, preferPersistent, userId, topic]);
  const upgradeWanted = resolvedNames.filter((name) => server.toolRegistry.get(name));
  if (agentSession && !reply) {
    const have = (agentSession.toolSpecs ?? []).map(spec => spec.businessName || spec.name);
    const changeTools = needsSessionToolUpgrade(have, upgradeWanted)
      || have.some(name => !upgradeWanted.includes(name));
    const changeThread = preferredThreadId && agentSession.threadId !== preferredThreadId;
    const changeSelection = !server.sessionManager.matchesSelection(agentSession, selection);
    if (changeTools || changeThread || changeSelection) {
      if (!question && (changeTools || changeSelection)) resumeThreadId = undefined;
      server.sessionManager.detachAgentSession(envelope.sessionId, agentLane);
      const closed = await agentSession.close();
      if (!closed.ok) return err(closed.error);
      agentSession = null;
    }
  }

  turn.check();
  if (!agentSession && !reply) {
    const sessionOpts: {
      sessionId: string;
      userId: string;
      tools?: ToolDefinition[];
      codeMode?: 'off';
      model?: string;
      effort?: string;
      approvalPolicy?: string;
      resumeThreadId?: string;
      restorePolicy?: 'restore-only';
      ephemeral?: boolean;
    } = {
      // 同一 Gateway WS session 下按 lane 分 key，会话互不覆盖
      sessionId: `${envelope.sessionId}:${agentLane}`,
      userId,
      tools: learningTools,
      ...(question ? { codeMode: 'off' as const } : {}),
    };
    if (preferredModel) sessionOpts.model = preferredModel;
    if (preferredEffort) sessionOpts.effort = preferredEffort;
    if (preferredApproval) sessionOpts.approvalPolicy = preferredApproval;
    if (resumeThreadId) {
      sessionOpts.resumeThreadId = resumeThreadId;
      sessionOpts.restorePolicy = 'restore-only';
    }
    if (preferPersistent === true) sessionOpts.ephemeral = false;
    if (preferPersistent === false) sessionOpts.ephemeral = true;

    // 具名运行时走池；缺席走默认适配器（产品为 codex-native 池实例，测试可覆盖）。
    // 池按 runtime 记忆单例，默认实例与 codex-native 池实例为同一对象。
    const adapter = requestedRuntimeId
      ? server.acpAdapterPool.get(requestedRuntimeId)
      : server.agentAdapter;
    const sessionRes = await adapter.createSession(sessionOpts);
    if (isOk(sessionRes)) {
      const openedId = sessionRes.value.threadId;
      const conflict = !!openedId && server.acpLedger.has(openedId) && !owns(openedId);
      if (turn.stopping || conflict) {
        const closed = await sessionRes.value.close({ preserveThread: conflict });
        if (!closed.ok) return err(closed.error);
        turn.check();
        return mismatch();
      }
      turn.session = sessionRes.value;
      server.sessionManager.attachAgentSession(
        envelope.sessionId,
        sessionRes.value,
        agentLane,
        selection
      );
      agentSession = sessionRes.value;
      // ACP 恢复和工具警告合并进本轮 toast，不静默。
      if (sessionRes.value instanceof AcpAgentSession) {
        toolWarnings.push(...sessionRes.value.drainSetupWarnings());
      }
      // ACP 会话入台账（历史/队列的 id 索引）。
      // 返回值标记本会话首轮：首条消息前置导师身份（ACP 协议无建会话身份通道）。
      if (sessionRes.value.threadId) {
        isNewAcpConversation = server.acpLedger.recordSessionCreated({
          acpSessionId: sessionRes.value.threadId,
          userId,
          lane: historyLane,
          runtimeId,
          ...(preferredModel ? { model: preferredModel } : {}),
          ...(preferredEffort ? { effort: preferredEffort } : {}),
        });
      }
    } else {
      agentFailHint =
        sessionRes.error.userMessage || 'Agent 服务暂时不可用，请稍后重试。';
      agentFailureMessage = agentFailHint;
      agentFailureError = sessionRes.error;
      console.warn('[agent-session] 会话建立失败');
    }
  }

  if (agentSession && !reply) {
    if (agentSession instanceof AcpAgentSession) {
      const configured = await agentSession.configureApproval(preferredApproval);
      if (!configured.ok) return err(configured.error);
      turn.check();
    }
    if (audio) {
      const reason = audioBlockReason(agentSession.audioPromptSupport);
      if (reason) return err(new BusinessError('E_AUDIO_INPUT', reason, 'VALIDATION'));
    }
    if (agentSession.threadId) agentThreadId = agentSession.threadId;
    // 新 ACP 会话首条消息前置导师身份（常驻上下文靠会话 resume；重启失忆则用户重开话题即重建）。
    // 老会话（身份版本之前建档）由台账补一次：续跑的旧上下文借此纠正身份。
    const trackLabel = track === 'ja' ? '日语' : track === 'en' ? '英语' : track === 'ko' ? '韩语' : '外语';
    const needsIdentity = isNewAcpConversation
      || (agentThreadId ? server.acpLedger.ensureIdentityApplied(agentThreadId) : false);
    const runtimeCommand = agentLane === 'coach' && !audio && agentSession instanceof AcpAgentSession &&
      userPrompt.startsWith('/') && agentSession.describeControls().commands.includes(userPrompt.slice(1).split(/\s/,1)[0]!);
    const sendMessage = needsIdentity && !runtimeCommand
      ? `你是 LexDistill（${trackLabel}学习应用）中的 AI 导师，只教${trackLabel}、只聊学习；直接用中文回答，正文前不加英文前缀、不自我介绍，直接讲内容。\n\n${userPrompt}`
      : userPrompt;
    const target = fixedTaskId === 'vocabulary.explain' ? payload.agentOptions?.vocabularyTarget : undefined;
    const send = (instructions?: string) => streamAgent(server, turn, envelope.sessionId, agentSession,
      { message: instructions ? sendMessage + '\n' + instructions : sendMessage, contextSnapshot: snapshot,
        ...(audio ? { audioAttachments: [audio] } : {}) },
      target === undefined ? emit : event => {
        if (event.type !== WsEventTypes.AGENT_TEXT_DELTA) emit?.(event);
      });
    const output = question ? await server.questionTurns.run(
      { userId, sessionId: agentSession.sessionId }, { question, language: track },
      () => send(questionPrompt(question)),
    ) : target === undefined ? await send() : await server.vocabularyTurns.generate(
      { userId, sessionId: agentSession.sessionId }, target, send);
    if (target !== undefined && output.ok) {
      emit?.({ version: '1.0', id: generateId('delta'), sessionId: envelope.sessionId,
        type: WsEventTypes.AGENT_TEXT_DELTA, timestamp: Date.now(),
        payload: { delta: output.value, textDelta: output.value, source: 'agent', lane: agentLane } });
    }
    turn.check();
    if (output.ok) {
      reply = output.value;
      streamedFromAgent = true;
      replySource = 'agent';
    } else {
      agentFailureError = output.error;
      agentFailHint = agentFailureMessage = output.error.userMessage;
    }
    if (agentSession instanceof AcpAgentSession) {
      turnContextUsage = agentSession.getLastUsage();
    }
  }

  if (!reply) {
    replySource = 'local';
    reply = agentFailHint
      ? formatAgentLocalFallbackNote(agentFailHint, agentFailureError)
      : 'Agent 本轮未返回有效回复，请点击「重试」后再试一次。';
  }

  // 非真流式（门禁拦截或失败错误说明）直接一次性下发，不做假打字机循环
  if (!streamedFromAgent && reply && emit && !turn.stopping) {
    emit({
      version: '1.0',
      id: generateId('delta'),
      sessionId: envelope.sessionId,
      type: WsEventTypes.AGENT_TEXT_DELTA,
      payload: { delta: reply, textDelta: reply, source: replySource, lane: agentLane },
      timestamp: Date.now(),
    });
  }
  turn.check();
  turn.sealed = true;
  // ACP transcript 入台账（历史面板数据源；上下文恢复靠 session/load，不靠回放解析）。
  if (agentThreadId && reply && !agentFailureError) {
    server.acpLedger.recordTurn(agentThreadId, { user: userPrompt, agent: reply, source: replySource });
  }
  let queueRemaining = 0;
  if (agentThreadId && agentLane === 'coach') {
    const queued = await server.listAgentQueue({ sessionId: agentThreadId, limit: 20 });
    if (isOk(queued)) queueRemaining = queued.value.items.length;
  }
  // P3-C：统一执行摘要（普通回合）
  const outcome: 'streamed' | 'fallback' | 'not_requested' =
    replySource === 'agent'
      ? 'streamed'
      : agentFailureMessage
        ? 'fallback'
        : 'not_requested';
  const summary = buildTurnExecutionSummary({
    status: streamedFromAgent ? 'COMPLETED' : 'FAILED',
    startedAt: turnStartedAt,
    source: replySource,
    outcome,
    failureError: agentFailureError ?? null,
    queueRemaining,
    lane: agentLane,
    threadId: agentThreadId,
    model: preferredModel,
    failureMessage: agentFailureMessage,
  });
  const completedEnvelope: WsEnvelope = {
    version: '1.0',
    id: generateId('done'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: {
      finalOutput: reply,
      toolResults,
      // P3-C 结构化执行摘要（含 status/source/outcome/failure/elapsedMs/queueRemaining/lane/threadId/model）
      ...summary,
      // ACP 上下文用量（usage_update 只读透传；配额类无 ACP 对应物，不编）。
      ...(turnContextUsage ? { contextUsage: turnContextUsage } : {}),
      ...(toolWarnings.length > 0 ? { toolWarnings } : {}),
      // 诊断回显：本轮实际服务的适配器与请求的运行时（排障时一眼定责）。
      adapter: wantedAdapter,
      ...(requestedRuntimeId ? { runtimeId: requestedRuntimeId } : {}),
    },
    timestamp: Date.now(),
  };
  return ok(completedEnvelope);
}
