# LexDistill - Agent 运行时架构规格说明书 (Agent Runtime Specification)

> **文档版本**：v1.0  
> **所属包定义**：`packages/agent-runtime`（`src/contracts` 接口抽象 ＋ `src/adapters` Codex/Responses 适配器）
> **核心原则**：核心领域与任何 AI SDK 物理隔离，Provider-Specific 代码 100% 封闭在 Adapter 内。

---

## 一、统一领域接口抽象 (`packages/agent-runtime/src/contracts`)

业务层只认识系统内部的核心抽象，绝不直接调用任何具体大模型厂商的 API。

```typescript
// 1. 统一 Adapter 契约
export interface AgentAdapter {
  readonly id: string;
  readonly name: string;

  createSession(params: CreateSessionParams): Promise<AgentSession>;
  resumeSession(sessionId: string): Promise<AgentSession>;
}

export interface CreateSessionParams {
  sessionId: string;
  userId: string;
  systemPrompt?: string;
  dynamicTools?: ToolDefinition[];
}

// 2. 统一 Session 契约
export interface AgentSession {
  readonly sessionId: string;

  /**
   * 发送消息并返回标准化事件流 (异步迭代器)
   */
  send(input: AgentInput): AsyncIterable<AgentEvent>;

  /**
   * 客户端或服务端工具执行完毕后，向 Agent 提交结果
   */
  submitToolResult(callId: string, result: unknown): Promise<void>;

  /**
   * 提交用户的授权审批决策
   */
  submitApproval(approvalId: string, approved: boolean): Promise<void>;

  /**
   * 打断当前生成轮次
   */
  interrupt(): Promise<void>;

  /**
   * 销毁并关闭会话
   */
  close(): Promise<void>;
}

// 3. 统一输入与不可变上下文快照
export interface AgentInput {
  message: string;
  contextSnapshot?: ContextSnapshot;
}

export interface ContextSnapshot {
  targetLanguage: 'ja' | 'en';
  learnerLevel: string;
  currentQuestion?: {
    id: string;
    content: string;
    correctAnswer: string;
    userAnswer?: string;
  };
  topWeaknesses?: string[];
  selectedWord?: string;
  metadata?: Record<string, unknown>;
}
```

---

## 二、标准化事件流定义 (`AgentEvent`)

外部 Provider 返回的各种异构流式协议，均由 Adapter 归一化为如下事件：

```typescript
export type AgentEvent =
  | { type: 'TEXT_DELTA'; delta: string }
  | { type: 'REASONING_STARTED' }
  | { type: 'REASONING_DELTA'; delta: string }
  | { type: 'REASONING_COMPLETED' }
  | { type: 'TOOL_CALL_REQUESTED'; callId: string; toolName: string; input: Record<string, unknown> }
  | { type: 'TOOL_CALL_COMPLETED'; callId: string; result: unknown }
  | { type: 'APPROVAL_REQUESTED'; approvalId: string; action: string; description: string; riskLevel: string }
  | { type: 'ERROR'; error: { code: string; message: string; details?: unknown } }
  | { type: 'COMPLETED'; finalOutput?: string; tokenUsage?: { total: number } };
```

---

## 三、ACP 多运行时原生对接机制 (`packages/agent-runtime/src/adapters/acp`)

Agent Gateway 通过 `@yitom/acp-client` 与 `AcpAdapter` 统一接入兼容 Agent Client Protocol (ACP) 的外部编码/推理运行时（`codex-acp`、`claude`、`opencode`、`custom` 等），并由网关 `AcpAdapterPool` 按运行时热复用会话、注入 Session MCP Tool Bridge：

```
┌──────────────────────────────────────┐          ┌──────────────────────────────────────┐
│        ACP 运行时原生事件/工具机制    │          │       LexDistill 统一抽象          │
├──────────────────────────────────────┤          ├──────────────────────────────────────┤
│ ACP Thread / Session                 │ ◄──────► │ AgentSession                         │
│ Turn                                 │ ◄──────► │ 单次 send() 轮次周期                  │
│ Agent message chunk                  │ ◄──────► │ AgentEvent.TEXT_DELTA                │
│ Agent thought chunk                  │ ◄──────► │ AgentEvent.REASONING_DELTA           │
│ Session MCP Tool Call                │ ◄──────► │ AgentEvent.TOOL_CALL_REQUESTED       │
│ Permission Request Intercept         │ ◄──────► │ AgentEvent.APPROVAL_REQUESTED        │
│ Gateway Permission & Sandbox Guard   │ ◄──────► │ 网关权限拦截与安全沙盒隔离           │
└──────────────────────────────────────┘          └──────────────────────────────────────┘
```

### 3.1 核心对接关键流程
1. **Session 绑定**：
   - 学习会话创建时，`AcpAdapter` 通过 `AcpAdapterPool` 复用温进程并建立/恢复 ACP 会话；
   - 用户做题过程的多轮答疑挂载在同一会话或网关台账记录下，保持上下文记忆连贯。
2. **Session MCP Tool Bridge**：
   - `AcpAdapter` 在创建会话时通过 `SessionToolBridge` 动态挂载按轮/按会话隔离的 MCP 工具，使 Agent 按需调用 `learning.content`、`learning.progress`、`learning.submit_grade` 等工具。
3. **安全沙箱与审批拦截 (Approvals)**：
   - 当 Agent 发起敏感工具调用时，由网关拦截并生成内部 `APPROVAL_REQUESTED`，经 Gateway 转发至前端弹出确认交互。

---

## 四、Adapter 扩展约束

本架构通过统一的 `AgentAdapter` 契约保持领域业务代码与模型运行时解耦：

1. **`AcpAdapter` (唯一生产运行时通路)**：
   - 由 `AcpAdapterPool` 与 `runtime-catalog.ts` 管理可用运行时（内置 ACP 客户端及自定义 OpenAI/Codex provider）。
   - 工具调用经 Session MCP Bridge 回落到本域注册的 `ToolRegistry` 执行与校验。
2. **`MockAdapter` / 测试桩**：
   - 仅用于集成测试中的受控回归验证，禁止用于生产旁路或伪造 AI 响应。

### 工具通道优先级 (与 AGENTS.md 1.6 对齐)
1. **最高优先**：引擎原生 dynamic tool / function call → Gateway `ToolRouter` → `tool-core` 注册工具。
2. **最低优先 / 可选**：MCP，仅用于 Anki、Notion 等外部异构系统，不得成为学习域默认总线。

### 新工具上线门禁（强制）
任何新 Tool 在 `registerGatewayTools`（或各域 `registerXTools`）注册上线前，必须配齐以下测试，缺一不可：
1. **schema 拒绝测试**：`safeParse` 非法输入（空必填、越界枚举、超长/超量）必须失败；
2. **真仓储 round-trip**：`new XxxTool(new DrizzleLearnerRepository(':memory:')).execute()` 落库可回读；
3. **元数据锁定**：`name/location/permission` 断言（CLIENT 工具还要断言网关侧无副作用、只回显）；
4. **降级语义**（如有）：缺 adapter / 缺登录时必须显式报错（`E_*_NO_ADAPTER`），禁止静默编造。
5. **选型登记**：需进入回合子集或固定任务的工具，必须在 `runtime/router/tool-catalog.ts` 登记（hint 表或 `TASK_TOOL_PRESETS`），不得只在前端 `agentOptions.tools` 写字面量；教材 MCP 服务器形状/命名改动必须走 `modules/library/mcp/textbook-mcp-catalog.ts` 并同步其测试。
参考样例：`apps/gateway/src/__tests__/ui-command-tools.test.ts`（Client Tool）、`apps/gateway/src/modules/library/__tests__/knowledge-points.test.ts`（Server Tool + 真仓储）。

---

## 五、上游学习者画像注入状态与多视角路线图

> **当前策略（Paused）**：在多视角学习者画像方案定型并完成验证前，对话/批改通路暂停向 AI 模型上送学习者画像字段（`ContextBuilder.build` / `buildTurnSnapshot`、`TextbookGrading` 与 Web 端快照构建器均固定传递 `learnerLevel: 'UNKNOWN'`，不再注入 `learnerDigest` 与 `topWeaknesses`）。

后续恢复与演进计划（待基础链路与可观测性就绪后实施，详见 [learner-model.md](learner-model.md)）：
1. 通过按需 **Multi-Lens（多视角）画像视角** 替代单一大 JSON 上下文注入（例如仅在对应意图按需组装：能力轨迹视角、近期错因聚合视角、教材/当前单元掌握度视角、学习偏好与节奏视角）。
2. 各 AI 能力仅声明其所需视角（最小权限与最少 Token 注入），由宿主校验轨道归属后再决定是否附带。
