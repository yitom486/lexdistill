# LexDistill Agent 运行时

本文记录当前调用路径和候选方案。任务状态和交接证据统一写入 [桌面版交接台账](desktop-learning-plan.md#交接台账)。旧版 CodexAdapter 草案可从 Git 历史查看。

## 当前路径

| 入口 | 当前责任 | 需要保留的边界 |
| --- | --- | --- |
| [Gateway](../apps/gateway/src/runtime/gateway-runtime.ts) | 会话、消息分发、模型池及工具装配 | 学习领域依赖 [Agent 契约](../packages/agent-runtime/src/contracts)，由网关绑定具体运行时 |
| [回合处理](../apps/gateway/src/runtime/handlers/turn-handlers.ts) | 结合 [学习快照](../apps/gateway/src/runtime/context/context-builder.ts)、[路由](../apps/gateway/src/runtime/router/agent-router.ts) 和用户选项处理一次请求 | 主通路 learning-loop 使用 ACP。responses-lite 只返回命中的课程资料。未命中时继续 ACP 回合，沿用用户的模型配置 |
| [ACP 适配器](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) | 将会话、权限请求、文本及图像送往引擎，规范化输出事件 | 启动细节在 [运行时池](../apps/gateway/src/infrastructure/acp/acp-adapter-pool.ts)。批量场景另查 [批处理接线](../apps/gateway/src/infrastructure/agentpools/acp-pool-agent.ts) |
| [工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts) | 选择会话可见工具，固定任务优先。回合处理器还接收显式工具名，按注册表取实现 | 工具可见性与写入授权分开检查。会话复用时查 [工具集合升级逻辑](../apps/gateway/src/runtime/router/session-tools.ts) |
| [会话 MCP 桥](../apps/gateway/src/runtime/mcp/session-tool-bridge.ts) | 将本次会话的工具子集暴露给 ACP。工具执行进入注册表，关闭时撤销对应端点 | 同进程业务调用继续复用原有实现。教材按章节使用 [教材 MCP](../apps/gateway/src/modules/library/mcp)，避免跨任务或跨用户读写 |
| [会话历史](../apps/gateway/src/runtime/acp-history/acp-conversation-ledger.ts) | 保存对话与队列信息 | 学习结果以业务事务为准。恢复聊天、恢复任务、对账业务写入分别验证 |

当前 ACP 适配器对 interrupt 和 steer 返回不支持；[控制处理器](../apps/gateway/src/runtime/handlers/control-handlers.ts) 仍会发出 INTERRUPTED。不得从界面停流推断模型停止。SDK 版本、音频能力协商及 5 个升级影响点见 [桌面计划第 4 节](desktop-learning-plan.md#4-acp-和语音的实际边界)。

## Pi 组件评估

**2026-12-15 核对，未接入生产。** 本机 Pi 源码快照为 [356d346e4](https://github.com/earendil-works/pi/tree/356d346e48a8c88f59e92981b20ffe30245cc39f/packages)，三个官方包的本机清单均为 1.7.0。下表的 npm 版本来自本次独立查询，供复核。正式采用时仍需按通过验证的版本固定依赖。

| 候选 | 可以解决什么 | LexDistill 的决定与验证入口 |
| --- | --- | --- |
| [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) · [1.10.0 清单](https://registry.npmjs.org/@earendil-works%2fpi-durable/1.10.0) | 保存会话、模型轮次、任务和工具执行状态，支持重启后继续。上游标记为实验性 | **D1 先做单章提炼对照**。它依赖 pi-ai、Chord 和 pi-telemetry。先证明能否保留 ACP 执行权与用户配置。避免两个执行器同时重试同一外部调用 |
| [Chord](https://github.com/earendil-works/pi/blob/main/packages/chord/README.md) · [1.10.0 清单](https://registry.npmjs.org/@earendil-works%2fchord/1.10.0) | 跨进程对象、事务文档、引用、任务、连接和插件生命周期 | **H1 暂不直接引入**。若采用 Durable，先限于其内部依赖。只有出现独立 worker 与宿主必须共享可恢复状态的实例才做对照。保留 Gateway 的 HTTP、WebSocket 和 SQLite 约定 |
| [Pi Telemetry](https://github.com/earendil-works/pi/blob/main/packages/telemetry/README.md) · [1.10.0 清单](https://registry.npmjs.org/@earendil-works%2fpi-telemetry/1.10.0) | 上下文、追踪、指标契约及内存实现。导出需要另接适配器 | **O1 验证官方 `@earendil-works/pi-telemetry`**。先在 Gateway 验证本地追踪与现有日志的关联，不引入第三方宿主扩展或外部采集服务 |

三个官方包的上述版本声明 Node ≥ 22.19.0。现产品使用 Bun 编译 Gateway Sidecar。先验证导入、编译、启动、存储驱动、安装体积、退出和无全局 Node 环境下的行为。引入额外运行时或迁移学习数据需要单独决策。试验在独立目录和临时数据库中运行，禁止引用开发机私有 checkout 作为产品依赖。

### O1 · 先让一次失败可以被解释

- 跟踪一次导师回合或单章提炼，从接收请求、等待模型、首次输出、工具执行、业务提交到取消或结束。只使用本地生成的关联号。重试另记尝试号，记录是否确认取消和资源是否释放。
- 只允许操作名、经过枚举的结果与错误类别、耗时、重试次数、队列深度和运行时已报告的用量。缺失用量保留未知。日志不得采集用户身份、提示词、答案、原文、原始音频、文件路径、密钥、MCP 端点和工具实参。测意外异常文本的脱敏。
- 先本机、默认无外发。设置队列容量、保留上限、退出等待上限及关闭开关。故障注入包括采集关闭、导出超时、队列满和应用退出。业务结果相同、资源释放、能关联失败位置才算通过。遥测不用于恢复或学习判分。

### D1 · 一章教材的恢复对照

以 [教材任务注册表](../apps/gateway/src/modules/library/application/pipeline-job-runner.ts)、[章级事务测试](../apps/gateway/src/modules/library/__tests__/lesson-content-transaction.integration.test.ts) 为现状基线。先用确定性适配器、独立进程和临时 SQLite 比较现有实现与候选实现。记录外部调用数、已提交章节数、恢复耗时、退出后进程和新增依赖。不能只测正向重启。

| 故障注入点 | 必须观察到 |
| --- | --- |
| 请求发出前退出 | 恢复时复用原任务身份与用户选择。未取消且预算允许时才开始 |
| 请求已发出、结果未知 | 先查询可用的回执或标为待确认。不能盲目重发可能收费的请求。无法确定是否已执行时保留不确定状态 |
| 章节已提交、任务检查点尚未更新 | 先按任务、章节、输入版本和提交标识回读已提交事实，避免重复生成、写库或计数 |
| 取消后迟到回执、重复启动或跨用户恢复 | 旧任务不得覆盖新结果。停止的任务不能因重启自动复活。其他用户不得读取或继续该任务 |
| 持久层写失败、运行时升级或不可用 | 不报告成功，已提交学习内容仍可读。撤回试验后原有路径仍能读取原库 |

重放只对可验证的幂等操作开放。模型调用、文件变更和学习记录写入的责任分别明确。业务写入只经现有领域命令；Pi 若被采用只保管执行进度，不复制完整学情。若现有机制能以更少依赖达到同一恢复标准，记录不采用的理由和数据即可关闭 D1。

### H1 · 何时需要直接接入 Chord

仅在 D1 出现确切跨进程需求时启动。先为一个任务指定唯一拥有者，比较独立 worker 中断、客户端断开重连、主机退出、版本不同、越权访问时的行为。若需要同时写两套业务状态、替换现有客户端协议或强制所有教学模块依赖 Chord，就暂停扩展并记录原因。

## 工具注册与验证

### 新工具上线门禁（强制）
任何新 Tool 在 `registerGatewayTools`（或各域 `registerXTools`）注册上线前，必须配齐以下测试，缺一不可：
1. **schema 拒绝测试**：`safeParse` 非法输入（空必填、越界枚举、超长/超量）必须失败；
2. **真仓储 round-trip**：`new XxxTool(new DrizzleLearnerRepository(':memory:')).execute()` 落库可回读；
3. **元数据锁定**：`name/location/permission` 断言（CLIENT 工具还要断言网关侧无副作用、只回显）；
4. **降级语义**（如有）：缺 adapter / 缺登录时必须显式报错（`E_*_NO_ADAPTER`），禁止静默编造。
5. **选型登记**：需进入回合子集或固定任务的工具，必须在 `runtime/router/tool-catalog.ts` 登记（hint 表或 `TASK_TOOL_PRESETS`），不得只在前端 `agentOptions.tools` 写字面量；教材 MCP 服务器形状/命名改动必须走 `modules/library/mcp/textbook-mcp-catalog.ts` 并同步其测试。
参考样例：`apps/gateway/src/__tests__/ui-command-tools.test.ts`（Client Tool）、`apps/gateway/src/modules/library/__tests__/knowledge-points.test.ts`（Server Tool + 真仓储）。
