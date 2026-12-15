# LexDistill 桌面端系统架构

当前实现采用模块化单体。开发顺序与状态见 [交接台账](desktop-learning-plan.md#交接台账)，运行时协议和 Pi 组件评估见 [Agent 运行时](agent-runtime.md)。下文描述当前实现，第三节保留早期选型背景。

## 一、系统边界

| 边界 | 入口 | 责任 |
| --- | --- | --- |
| 桌面壳 | [Tauri](../apps/desktop/src-tauri/src/lib.rs) | 选择本机端口、管理 Gateway 子进程、系统能力和退出清理 |
| 学习界面 | [React](../apps/web/src) | 交互、学习材料展示、音频采集和播放、服务端查询缓存与本地偏好 |
| 本机网关 | [启动入口](../apps/gateway/src/bootstrap/start-gateway.ts) | 在本机回环地址承载 Hono HTTP 与 WebSocket。业务模块和运行时在同一 Gateway 中装配 |
| 领域与数据 | [业务模块](../apps/gateway/src/modules)、[共享包](../packages/README.md) | 领域规则、作答与学情归属、SQLite 事务和迁移。客户端不直接修改学习库 |
| 模型与工具 | [运行时](../apps/gateway/src/runtime/README.md) | 为学习主通路选择 ACP 适配器，装配会话上下文和工具，协调流式事件与批量任务 |

## 二、依赖与持久化

- 网关装配入口组合各领域的公开能力。跨模块依赖通过公开接口或明确注入，现有例外见 [模块边界测试](../apps/gateway/src/__tests__/module-boundaries.test.ts)。
- 学习业务经应用用例和仓储读写 SQLite。FSRS 由学习算法包维护。会话历史、待执行任务和学习结果具有不同生命周期。
- 运行时遥测只用于排障。Pi Durable、Chord 和官方 Pi Telemetry 处于评估阶段，当前没有要求桌面用户额外部署这些服务。

## 三、客户端与数据库管理架构决策 (Tauri vs Next.js vs Vite)

针对用户的核心疑问：**“客户端采用 Tauri，数据库是放在 Tauri Rust 层管理更好，还是用 Next.js 这类框架直接对接更好？”**

针对当前桌面主产品，我们采用**“Vite/React 共享界面 + 模块化单体 Gateway 统一管库 + Tauri 桌面外壳”**。浏览器运行态服务于开发、预览与调试，不构成必须单独发行的产品：

### 3.1 方案优缺点深度对比

| 评估维度 | 方案 A：Tauri Rust 直接管库 | 方案 B：Next.js 全栈直连 | 方案 C (采纳方案)：Gateway 统一管库 + Vite 前端 + Tauri 壳 |
| :--- | :--- | :--- | :--- |
| **多端同构性** | Web 客户端不能直接调用 Tauri Rust IPC，需另设浏览器接口。 | SSR、Server Actions 与桌面本地封装需额外设计。 | Web 与 Tauri 桌面复用 React 界面和 Gateway 协议；Android 需适配移动 UI，并另行决定 Gateway 运行与数据同步方式。 |
| **安装包与资源开销** | Tauri 壳轻，但业务若迁入 Rust 有迁移成本。 | SSR 与桌面本地运行时需额外设计。 | Windows 当前实测：NSIS 安装包约 31.9 MB、MSI 约 45.7 MB；Gateway Sidecar 解包后约 111 MB。 |
| **数据库一致性** | 业务逻辑下沉到 Rust，需要维护复杂的 Rust SQL 与前端 TypeScript 序列化。 | 严重受限于 Vercel / Node 部署范式，不利于轻量离线运行。 | **极高**。在 Gateway 内通过 TypeScript ORM/Repository 统一管理，与领域模型零距离。 |
| **单机离线运行能力** | 可在 Tauri 本地实现。 | 通常依赖外部服务或额外本地运行时。 | 桌面端通过本机 Sidecar + SQLite 支持；Android 离线能力尚未定案，不能从桌面实现直接推导。 |

### 3.2 架构实施原则
1. **统一由 Gateway 提供数据抽象**：
   - 学习数据经 Gateway 访问，仓储与迁移见 `apps/gateway/src/modules`、`packages/storage-sqlite`。
   - 业务、做题记录与错题本的 SQL 逻辑集中于 Gateway，绝不在前端散落裸露 SQL。
2. **Web 客户端轻量化 (`apps/web`)**：
   - 采用 **Vite + React 19**，开发体验极速，构建出标准的静态产物目录 `dist/`。
3. **Tauri 桌面端无缝接入 (`apps/desktop`)**：
   - Tauri 的 `tauri.conf.json` 中 `frontendDist` 直接指向 `../web/dist`，复用 React 界面构建 Windows / macOS / Linux 桌面应用。

### 3.3 Android 伴随端策略

- Android 是桌面端之后的轻量伴随端目标，首期聚焦卡片复习、练习与学习记录，不要求手机本地运行 Agent / ACP。
- React 界面与 `packages/protocol` 契约可以复用；手机布局、触控与系统权限需要适配。
- 当前 Gateway Sidecar 构建脚本只生成桌面目标。Android 开工前必须先决定 Gateway 由远程服务提供，还是建设移动端本地实现；同时明确离线与跨设备数据策略。
- 若未来需要 Android AI 辅导，优先由可访问的远程 Gateway 执行 Agent，手机只提交请求并展示流式结果。手机本地 Agent 不属于当前目标。

---

## 四、学习数据流

1. 导师请求带入当前题目、课文或技能摘要。[回合处理](../apps/gateway/src/runtime/handlers/turn-handlers.ts) 区分本地课程快查和 ACP 学习主通路。
2. 普通客观题经 [HTTP 作答接口](../apps/gateway/src/modules/practice/http/answer-routes.ts) 提交，由服务端依据已保存题目判分。教材与题库入口按各自作答快照处理。
3. [教材主观题批改](../apps/gateway/src/modules/practice/application/textbook-grading.ts) 绑定作答和评分任务，校验工具回执。无有效评分的失败任务保留未评分状态。
4. 学习结果以提交成功为准。聊天文本、模型建议和运行时追踪不能直接替代正式作答。复习评分由服务端计算并在事务内写入排程和活动。

## 五、工具执行边界

[工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts) 选择可见工具，执行时还需核对会话归属、参数、权限与业务写入条件。[会话 MCP 桥](../apps/gateway/src/runtime/mcp/session-tool-bridge.ts) 让 ACP 引擎调用已注册的会话工具。[ToolRouter](../apps/gateway/src/runtime/router/tool-router.ts) 的通用 EXTERNAL 分支目前返回 E_MCP_NOT_IMPLEMENTED，两条路径不可混同。工具注册与测试要求见 [运行时文档](agent-runtime.md#工具注册与验证)。
