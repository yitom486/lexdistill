# LexDistill 桌面版能力盘点与开发计划

2026-12-16 · 整合基线为主线 `db4ecc08` 和清理分支 `a5792361`。产品方向来自用户，里程碑与验收顺序为建议。文中的目标场景尚未交付。

## 交接台账

此表是桌面版跨 Agent 交接的唯一进度表。第 1～6 节说明目标和依据，第 7 节保留历史验收。先读本节，再按任务进入对应源码。涉及 Pi 时先读 [运行时选型记录](agent-runtime.md#pi-组件评估)。

**V2 已验证双轮原音、录音清理和本地音高对照，教师标注对照待验证。E1 专项训练已完成。S1 桌面更新进行中。** 2026-12-16，从 origin/master a2211693 接手。A1、A2、O1 已完成。模型统一由 @yitom/acp-client 0.4.9 管理，ChatGPT 使用 SDK 内置 codex-native，旧桥 ID 仅用于偏好迁移。CLI 0.177.4 通过已登录 ChatGPT 的 gpt-6-luna low 实测两步传码、恢复后写入、教材整章事务、中断和全局词及教材行讲解。原生 ChatGPT 已加入固定词汇工具运行时清单。用户已授权本项目真实模型验证，常规门禁仍跳过外部模型请求。D1 采用 SQLite v002 对账，未决请求需用户确认，强制覆盖也不会自动重发。暂不引入 Pi Durable。Gateway 独占任务调度，H1 未触发。第 3 节 C3 验收与第 7 节是历史数据，整合后的状态见下方 I0 验收。

**下一项。** 候选分支 `rc/desktop-beta` 已完成 UI1 和 S1d。UI2 的[工作台与阅读交互](desktop-interaction-design.md)通过本地门禁和 [Linux CI](https://github.com/yitom486/lexdistill/actions/runs/49774794460)，待安装态的中断与返回验证。UI3 代码 `0f937ae` 已通过 [Linux CI](https://github.com/yitom486/lexdistill/actions/runs/49793559199) 和 GPT‑6 Luna 原生单次批改与重放验证。下一项为安装态校验重新打开、断线核对与录音权限。发布前在干净桌面验证 S1 的系统授权、退出安装、重启及学习库恢复。尚未合入远端 master 或发布新版。

**A1 修改前的切入点。** 主线 `db4ecc08` 的 ACP 适配器已经调用 `handle.cancel()`，但网关仍使用 `void agentSession.interrupt()` 并立即返回 `INTERRUPTED`。先在 [流式测试](../apps/gateway/src/__tests__/agent-streaming.test.ts) 用受控适配器模拟中断成功、拒绝、超时及迟到事件。沿 [回合控制](../apps/gateway/src/runtime/handlers/control-handlers.ts) → [流式回合](../apps/gateway/src/runtime/handlers/turn-handlers.ts) → [ACP 会话](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) 分别验证请求送达、引擎停止与工具收尾。

### 如何续接和回写

1. 先读根目录 AGENTS.md，运行 `git status --short --branch` 和 `git log -1 --oneline`，核对工作区。基线 `6ed996b4` 早于 C1 至 C3 清理。交接分支已退役 `docs/tech-debt-cleanup-plan.md`，不要用旧清单覆盖此表。
2. 找到前置项已满足的任务，把状态改为“进行中”，填入日期、负责人和本次范围。已有负责人时先对齐进度。任务较大就拆成 A1a、A1b 等子项，保留父项，分别标记。
3. **每完成一个子项立即回写**，标注“已完成”“待验证”或“受阻”。同时在下方记录改动位置、测试命令与结果、未验证项和下一步。测试失败记录首个失败原因及复测结果。标记完成以该行验收条件为准，受控测试、真实模型和安装包验收分开记。
4. 离开前更新“下一项”和交接记录。受阻时写清继续条件和可以独立推进的任务。按 [工程手册](engineering-runbook.md) 检查工作区、测试和进程。只在本机留下日志不能代替仓库内的结论。

| ID | 状态 | 前置 | 工作与完成条件 |
| --- | --- | --- | --- |
| C1 | 已完成 | — | 退役旧 WebSocket 自报成绩，合并教材导入校验，收拢目标类型。证据见第 3、7 节 |
| C2 | 已完成 | C1 | 清除不可达路由和仅测试使用的工具转发层。用独立预期验证工具集合、未知键及固定任务 |
| C3 | 已完成 | C2 | [清理明细](#c3-清理明细)列明 26 个常驻工具与 11 个退役注册。已核对运行路径、旧数据读取和替代路径测试 |
| C3a | 已完成 | C2 | 收拢出题路径、移除静态适配器与新闻失败模板，保留历史来源读取 |
| C3b | 已完成 | C2 | 逐项复查静态分析候选、运行依赖和工具目录 |
| C3c | 已完成 | C2 | 退役无客户端使用的写工具与六个旧章节注册，事务与八种题型测试迁到实际 MCP 作用域 |
| C3d | 已完成 | C2 | 完成事件统一为协议摘要，卡片和声调图直连浏览器安全入口 |
| C3e | 已完成 | C2 | 消除出题入口对题库的第二次写入，验证所有权、难度、错误和写入次数 |
| R0 | 已完成 | — | 核对 ACP 与 Pi 各发布包和现有调用边界，记录取舍。仅完成调研，未安装 Pi 或升级产品依赖 |
| I0 | 已完成 | C3 | [整合验证](#i0-验收)覆盖主线与交接分支的 35 个冲突文件、运行时依赖和练习入口 |
| A1 | 已完成 | I0 | 区分停止请求、引擎结果与资源释放。拒绝和超时如实返回，迟到输出不能污染下一轮，不影响其他会话；先用受控测试证明 |
| A1a | 已完成 | I0 | 普通回合与队列共用中断、超时及会话隔离，覆盖拒绝和迟到响应 |
| A1b | 已完成 | A1a | ACP 停止证据、审批和 MCP 收尾、断连释放 |
| A2 | 已完成 | A1 | 核对 0.3.0 基线与 0.4.9 的会话、模型、代理和批任务。真实交互和批任务各验证一次，实测中断 |
| A2a | 已完成 | A1 | 统一 SDK 创建、探针、自定义供应商和路由，移除应用直接启动依赖 |
| A2b | 已完成 | A2a | 教材批处理复用 SDK，核对 Worker 隔离、终态与回收 |
| A2c | 已完成 | A2b | 通过 SDK 原生插件接入 ChatGPT，验证 gpt-6-luna，保留自定义供应商隔离及旧偏好 |
| O1 | 已完成 | A1 | 复用现有 OpenTelemetry 追踪，单独评估官方 Pi Telemetry（`@earendil-works/pi-telemetry`），用可关闭的本地追踪串起一个回合和一次工具执行。验证脱敏、容量上限和采集故障不影响学习 |
| D1 | 已完成 | A2、O1 | 取单章提炼做崩溃恢复对照。对比现有 SQLite 与 Pi Durable，验证重复执行、外部调用状态不明、取消和干净环境运行。结论可为不采用 |
| H1 | 未触发 | D1 | 仅实际出现跨进程状态所有权问题时评估直接使用 Chord。给出单一状态所有者、断连重连与退出证据，否则保留间接依赖方案 |
| L1 | 已完成 | C1 | 同语种交流与考试目标共存。先做旧档案升级与恢复验证，再打通今日活动。可与 A1 独立推进 |
| L1a | 已完成 | C1 | 按语种保留旧档案和历史证据，事务升级、恢复及目标校验 |
| L1b | 已完成 | L1a | 桌面配置交流兼考试，切换时读取已有语种档案，拒绝虚假保存 |
| L1c | 已完成 | L1a | 无教材今日活动、调整时长、替换、暂停与重启继续 |
| L2 | 已完成 | A2、L1 | 日语新闻和教材各完成一轮练习、随问、纠错、重启复测。参考第 1 节，不依赖 Pi 选型通过 |
| V1 | 已完成 | A2 | 原生音频单轮验证，换模型重查能力，验证取消、停播与设备释放，分清原音与转写 |
| V2 | 待验证 | V1、L2 | 验证连续对话、录音隐私、发音证据和教师标注对照，单列不支持评分的情形 |
| E1 | 已完成 | L2 | IELTS、N2 专项题型及评分依据与日常练习分开，模拟反馈可追溯 |
| UI1 | 已完成 | S1 | [首轮交互](desktop-interaction-design.md)已完成首次设置、今日学习和设置分区，6a86c9f 已通过 Linux CI。 |
| UI2 | 待验证 | UI1 | 已实现四组导航、明暗工作台、阅读引用、助教停靠与语种隔离。待安装态连真实模型复核中断、返回原位和迟到消息。 |
| UI3 | 待验证 | UI2 | 写作与阅读草稿、提交核对、批改去重、跟读设备提示已实现。待安装态重启、真实模型和硬件验收。 |
| S1d | 已完成 | S1 | 桌面启动仅使用 Tauri 分配的端口，启动慢或地址协商失败时阻止业务请求并提供重试。 |
| S1 | 进行中 | 本次拟发布功能 | 真实 Tauri 新装和升级、备份恢复、进程退出及已选运行时实测。未选中的 Pi 试验不阻塞发布 |

### 交接记录

每次追加一行。需要跨多轮完成的任务保留历史记录，表内状态只表示最新进展。

| 日期 / 负责人 / ID | 实现或证据 | 验证与遗留 | 下一步 |
| --- | --- | --- | --- |
| 2026-12-15 / Codex / C1 | [首轮清理](#3-第一批清理与保留边界) | 第 7 节为首轮测试基线，未实测模型及安装包 | C2 |
| 2026-12-15 / Codex / C2 | [工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts)、[回合处理](../apps/gateway/src/runtime/handlers/turn-handlers.ts)、[工具测试](../apps/gateway/src/__tests__/tool-catalog.test.ts) | 7 个相关测试文件 36 项通过，完整门禁见下方 C2 验收 | A1 |
| 2026-12-15 / Codex / R0 | [Pi 评估](agent-runtime.md#pi-组件评估)、第 4 节 SDK 声明检查 | 未验证 Bun 打包、重放、本地追踪、真实音频。无 Pi 生产依赖 | A1 → O1，A2 与 O1 完成后再做 D1 |
| 2026-12-15 / Codex / R0 补充 | 用户确认遥测组件为官方 Pi Telemetry，已统一计划和架构说明 | 核对依赖清单，尚未接入。C1 和 C2 仅覆盖已列明的清理范围 | O1 验证官方包，C3 继续审计 |
| 2026-12-15～16 / Codex / C3 | [清理明细](#c3-清理明细)、[注册表测试](../apps/gateway/src/__tests__/tool-catalog.test.ts)、[出题入口回归](../apps/gateway/src/__tests__/quiz-generation-entrypoints.test.ts) | 详见 C3 验收。前端与网关需一起更新 | A1 |
| 2026-12-16 / Codex / 交接 | 远端主线相对共同基线新增 3 个提交，双方改动有 62 个同名文件 | 未整合，C3 的测试结果只适用于交接分支 | I0 → A1 |
| 2026-12-16 / Codex / I0 | 整合 db4ecc08 和 a5792361，逐一核对 35 个冲突文件及自动合并路径 | 待验证 | 先核对工具和协议，再跑门禁 |
| 2026-12-16 / Codex / I0a | 已合并 HTTP 练习入口、MCP 教材提交与遥测依赖，保留主线 ACP-only 路由和锁文件 | 11 个文件 122 项定向测试通过 | I0b 全仓验证 |
| 2026-12-16 / Codex / I0b | 全仓验证完成，更新架构、协议、版本和工具基线 | 1,712 通过、7 跳过、0 失败。构建、冻结安装通过 | A1，先覆盖中断拒绝与超时 |
| 2026-12-16 / Codex / A1a | [回合所有权](../apps/gateway/src/runtime/session/active-turns.ts) 管理普通、队列、分通道互斥与限时收尾。中断请求复用同一结果，取消不写入片段 | agent-streaming 首测空闲和拒绝均误报 INTERRUPTED。修复后 bun test --timeout 20000 agent-streaming.test.ts turn-summary.test.ts 26 通过。首次冻结安装 750 包成功，Codex Linux 包链接 EDQUOT | A1b 验证 ACP stopReason、MCP、断连、桌面回执，修复安装环境 |
| 2026-12-16 / Codex / A1b | ACP 会话中断等待 prompt 的 cancelled，end_turn 不确认。关闭去重，拒绝重复恢复，建会话失败撤销 token | 新增三项首测失败（提前成功、token 泄漏），修复后 acp-session-approval 与 acp-session-config 26 通过。相同基线的主目录验证副本冻结安装 751 包通过 | 继续 MCP 在途收尾、WS 归属和客户端 |
| 2026-12-16 / Codex / A1b | MCP 即时撤权、等待在途调用，WS 绑定初始化会话，桌面按 turnId 消费，断连及退出清理。控制回执 INTERRUPT_ACK 与唯一流终态分开 | 首次类型检查测试桩缺 value，已修复。网关与 Web 增量类型检查通过，13 文件 103 项通过（含并行、总超时、释放失败与断连）。不能撤销业务已提交事务，远端无确认时保留失败 | A2 对照发布包，O1 评估。真实模型及安装包另验 |
| 2026-12-16 / Codex / A2 | 锁定 0.3.0 与隔离安装的正式 0.4.8 用 TS API 替换根及子路径声明，确认 internal 解析位置 | Gateway 语义诊断两版均 0，历史 19 项不再适用。13 文件 103 项含配置、路由、历史及批入口。尚未验证真实代理、交互、批任务和中断，不升级依赖 | 等待实测授权，先推进 O1 与独立恢复对照 |
| 2026-12-16 / Codex / O1 | 本地 OpenTelemetry 单独处理 ws.turn 与 MCP，LEXDISTILL_AGENT_TRACING=0 可关。仅结果类别、数量与耗时，按在途回合绑定父上下文。同步 SQLite 无外发队列，默认 2 万条每 200 次裁剪 | 首次按时间排序会在同毫秒反转，改验父 ID。15 文件 121 通过，覆盖关闭、容量、写故障、异常脱敏。隔离 Pi Telemetry 1.10.0 在 Bun、无 Node PATH 编译产物（105 MiB）均记录 203 spans，含异常原文，未采用。此结论仅覆盖 Agent 追踪 | D1 仅离线对照，A2 实测仍待验证 |
| 2026-12-16 / Codex / D1 | 临时 SQLite 实跑 executeTextbookPipeline、真 MCP 暂存和事务，另用 Pi Durable 1.10.0 + Chord SQLite、本地 HTTP 合成模型，独立进程强退后重开 | 现状发前退出再手动启动 1 调用，已发送未知再手动启动 2 调用，已提交再启动 1 调用共 1 章（467ms），取消 0 行，跨用户 E_NOT_FOUND。Pi 同 requestId 重复 1 调用，取消重开仍 aborted。崩溃重开 maxRetries=1 共 2 调用（2155ms），0 为 1 调用及 interrupted（102ms）。编译 106 MiB 无 Node 运行 faulted，instrumentCache.get 未初始化 | 不接入第二执行器。修正批处理超时和计时器，保留跨重启未知请求待确认的缺口 |
| 2026-12-16 / Codex / H1 | 保留 Gateway 单一状态所有者。Chord 仅在 Pi Durable 隔离试验中使用 | 未出现需宿主和独立 worker 共同写入恢复状态的实例。未引入产品依赖，未单独测 Chord 重连 | 若未来出现共享所有权，再启动专项验证 |
| 2026-12-16 / Codex / D1 | 批处理超时撤销本章作用域并退出本租约，保留其他 Worker，立即清除等待计时器。已取消回执不提交 | 原回归 2 章、2 次重试导致 6 次 ask，修复后 1 次 ask、1 次 cancel。agentpool-failure-isolation、lesson-content-transaction、pdf-file-flow 共 23 通过。单章进程由约 2.47s 降至 0.93s，取消约 1.03s、0 行 | 跨重启未知收费调用仍缺持久对账。A2 先验证独立 ACP 子进程。 |
| 2026-12-16 / Codex / A2 | 本地独立 ACP 协议子进程验证两个正式版本：0.3.0、0.4.8 的 AcpClient 经产品 AcpAdapter 各完成 1 次对话、1 次取消，同时实跑锁定 agentpools 0.1.9 的单 Worker 批请求 | 两个版本均收到 cancelled 且关闭成功。原生批请求 end_turn，关池 closeErrors=[]、panickedWorkers=0。仅合成协议端，未使用账户，真实模型及代理仍未验收 | 保持 0.3.0，授权后再做真实调用。 |
| 2026-12-16 / Codex / A1b | [共用事件流](../apps/gateway/src/runtime/handlers/agent-stream.ts) 收拢普通与队列，回执失效或静默结束时丢弃坏会话。建会话中止与已提交后关池失败均如实上报 | 两项新增测试首测误报，修复后 23 文件 150 通过。全仓首轮 1716 通过、7 跳过、11 失败，首个 textbook-outline 预期 2 章实际 0。9 项 PDFium 加载、1 项临时编译目录 EDQUOT、1 项导师测试仍假设立即中断。使用测试资源中的 PDFIUM_LIB_PATH、独立 TMPDIR，更新导师测试覆盖确认和拒绝，针对性 14 通过 | 按手册顺序复跑最终门禁 |
| 2026-12-16 / Codex / D1 | 复核 Pi Durable 1.10.0 编译，lazy 入口触发 instrumentCache.get，使用官方静态 stream 与 streamSimple 编译 106 MiB，在空 PATH 无全局 Node 下正常完成 | 编译产物重复提交及取消重开均只发 1 次。强退后 1 次重试共发 2 次（2107ms），零重试共发 1 次、interrupted（83ms）。未接真实 ACP 或用户学习库 | 本轮不采用，依据是重复执行风险、需额外协调 ACP 调用归属，静态编译已通过。后续恢复先补任务版本、外部回执及未决状态 |
| 2026-12-16 / Codex / D1 | 批处理首响应超时后撤销本章权限，最多等待 1 秒核对同一 ask 的 cancelled。确认停止可继续下一章，未确认则停用该 Worker，避免重复计费风险 | 第二轮全仓 1728 通过、7 跳过、1 失败，submission-correction 预期只失败 1 章实际 2 章。补上确认及未确认两条回归后，24 文件 155 通过，全仓 1729 通过、7 跳过、0 失败 | 保留跨进程重启后外部调用未决的风险。待 A2 真实链路验证 |
| 2026-12-16 / Codex / A2 | 对比 0.3.0 和 0.4.8 的代理开关与回环地址排除，复跑完整工程门禁 | 仅验证代理环境构造，未连外部代理或真实模型。隔离验证副本按手册依次 bun test --timeout 20000（155 通过）、bunx tsc -b --force、git diff --check、bun run test:all（1729 通过、7 跳过）、bun --filter @lexdistill/web build、bun install --frozen-lockfile --ignore-scripts 通过，构建有大分块提示 | 继续核对 ACP 非正常 stopReason 与普通回合失败的状态一致性，真实调用待授权 |
| 2026-12-16 / Codex / A1b | 正常完成仅接受成功输出。建会话、工具门禁或流式执行失败返回 FAILED。引擎主动取消、拒绝和超限的部分结果不写入成功历史 | bun test --timeout 20000 turn-summary.test.ts turn-fixed-task-runtime.test.ts acp-session-approval.test.ts 首测 7 项误报完成，修复后 35 通过 | 复核关闭超时后网关退出与资源释放，再跑全仓门禁 |
| 2026-12-16 / Codex / A1b | 空闲会话和 ACP 池退出设限，各运行时并行清理，迟到的建会话结果不能重新登记。无活动请求不接受审批，无释放回执不报成功 | bun test agent-streaming.test.ts acp-session-approval.test.ts 首测 4 失败，修复并加入 acp-session-config.test.ts 后 49 通过。退出超时仅记录未确认，不能证明无响应的远端已释放 | 重跑统一门禁并检查残留进程 |
| 2026-12-16 / Codex / D1 | 限制整章事务提交条件。收到 cancelled、refusal、max_tokens 或未知终态时立即撤权，丢弃暂存内容且不重发 | bun test --timeout 20000 lesson-content-transaction.integration.test.ts 首测除取消外其余 3 种异常均错误保存，复测 17 项通过。4 种异常均只发 1 次、词汇表 0 行 | 保留已提交章节的恢复对照，外部未决请求仍待持久对账 |
| 2026-12-16 / Codex / A1 | work/agent-lifecycle 基于 a2211693。因 /tmp 配额不足，在同基线独立副本使用冻结安装、测试 PDFium、独立 TMPDIR 与 ACP 台账。收尾前 37 个变更文件逐字节一致，已清除探针，两个目录无本次残留进程 | 最终依次通过 bun test --timeout 20000（24 文件 167 项）、bunx tsc -b --force、git diff --check、bun run test:all（315 文件 1741 通过、7 跳过、0 失败）、bun --filter @lexdistill/web build 和 bun install --frozen-lockfile --ignore-scripts。3 项联网新闻与 4 项桌面窗口跳过，仍有大分块警告。未验证安装包或存量库升级 | A2 获得本次真实请求授权后再验证交互、批任务、模型与中断。D1 外部请求未知时需要恢复对账。H1 未触发 |
| 2026-12-16 / Codex / A2 | 接续 0c67829，按用户要求将模型接入统一到 acp-client | 仓库旧直连接入已退役，交互和探针的启动逻辑分叉，教材池仍独立发送 ACP 请求。原 master 有并行工作，继续用独立分支 | A2a 收拢 SDK 入口，A2b 迁移教材会话并验证取消和关池 |
| 2026-12-16 / Codex / A2a | 通过 [统一客户端](../apps/gateway/src/infrastructure/acp/client.ts) 使用正式 @yitom/acp-client 0.4.9。对话、模型探测、自定义供应商和手动探针共用 SDK 插件。移除应用级桥接依赖、旧引擎文案匹配和未知运行时静默换模型 | bun test runtime-options.test.ts runtime-routing.test.ts 首测 2 项失败，修复后加 result.test.ts 共 25 通过。SDK 插件目录核对，保留原 9 个 ACP 协议运行时，SDK 自带原生传输不开放。默认桥沿用 2.1.1，需 SDK 启动器 bunx 可用 | A2b 迁移教材请求，验证 SDK 取消、关池与协议子进程 |
| 2026-12-16 / Codex / A2b | [教材驱动](../apps/gateway/src/infrastructure/acp/chapter-driver.ts) 移除第二套 ACP 传输和命令、代理、原生池依赖。一个任务共用 SDK 连接，按 Worker 绑定会话与工具白名单，按实际租约取消 | 首测新入口不存在。bun test chapter-driver.test.ts 使用正式 0.4.9 和本地独立 stdio 合成引擎 3 项通过，验证双会话隔离、中断回执、拒绝模型及释放 | 核对类型、全仓回归和入口边界。尚未使用真实账户 |
| 2026-12-16 / Codex / A2b | 教材与普通回合共用 AcpAdapter.configureSession。模型更新后依据新选项设置思考深度，拒绝配置时停止发送。热会话按运行时、模型、审批、档位及持久化选择隔离 | bun test agent-streaming.test.ts acp-session-config.test.ts chapter-driver.test.ts 首测配置拒绝后仍接受默认模型或档位共 4 失败。修复后 20 文件 217 项通过，bunx tsc -b --force 通过。仅本地合成 ACP 引擎 | 验证正式 SDK 交互与配置切换，更新运行手册并复跑完整门禁 |
| 2026-12-16 / Codex / A2 | 将选项探测、交互、真实 SDK 取消和章节并发的本地端到端测试保留在 [chapter-driver.test.ts](../apps/gateway/src/infrastructure/acp/__tests__/chapter-driver.test.ts) | bun test chapter-driver.test.ts 5 通过。通过 SDK 事件验证单次文本、模型级联、cancelled、关闭、双 Worker 隔离与设置拒绝。未用外部模型，未测真实代理与安装包 | 按工程手册复跑最终门禁，真实交互与批任务待本次授权 |
| 2026-12-16 / Codex / A2a | 审批选项交由 acp-client 的 pickAllowOptionId 选择。遵守 nonAutoApprovable 与 AbortSignal，释放监听器，拒绝已撤销的审批 | 隔离 bun test acp-session-approval.test.ts 首测 2 失败，原实现自动批准需确认的请求、将唯一拒绝项标为已选择。复测 23 通过 | 在包含 SDK 的完整副本复核类型与门禁 |
| 2026-12-16 / Codex / A2 | 独立空白 HOME、CODEX_HOME、ACP_DATA_DIR，清空凭据后通过生产 createRuntimeClient 调用默认插件 connect 和 disconnect。手动模型测试改为未授权时显式 skip | 实际桥接程序按 SDK 清单由 bunx 启动，initialize 协议版本 1，断开后 isConnected=false。未创建模型会话或发送 prompt。定向 21 文件 220 通过、1 个真实模型测试跳过 | 验证全仓与进程退出，真实模型及真实代理仍待验证 |
| 2026-12-16 / Codex / A1b | 独立 Gateway 与 Tauri sidecar 共用 shutdownGateway。关闭监听、任务与回合后释放 ACP 连接并结束追踪，收尾抛错退出码为 1。桌面等待上限从 1.5 秒改为 30 秒，已退出立即返回 | 收尾错误首测退出码误为 0，修复后 shutdown-control 7 通过。Rust 旧等待时长测试失败，修复后 cargo test --locked --offline --lib 5 通过。bun run build:sidecar 后临时空库启动 Linux 二进制，健康检查、9 个 ACP 运行时加 custom、25 个工具、stdin shutdown 退出码 0。未测试活跃真实模型或安装包 | 按手册重新执行工程门禁，检查进程残留 |
| 2026-12-16 / Codex / A1b | 会话释放无回执或断开超时向上传递失败，所有适配器结束后再清池。清除退役协议的忽略规则和旧池说明 | 复查前全仓 1747 通过、8 跳过。bun test --timeout 20000 chapter-driver.test.ts runtime-options.test.ts acp-session-config.test.ts acp-session-approval.test.ts shutdown-control.test.ts 首测 3 失败，其中释放超时误报成功、首个断开失败提前结束收尾，修复后 57 通过 | 复跑工程门禁及编译产物 |
| 2026-12-16 / Codex / A2a | 显式模型不在探针列表时保留真实模型列表并给出重新选择提示，禁止展示默认模型的思考档位 | 上项首测第三个失败为不存在的模型返回 medium。修复后 5 文件 57 通过 | 真实模型调用和代理验收仍待验证 |
| 2026-12-16 / Codex / A2a | 使用更新后的 Linux sidecar 复查 HTTP 边界 | bun run build:sidecar 通过。空 HOME 和独立数据库中，codex-native 的 options 请求返回 HTTP 400 E_ACP_RUNTIME_UNKNOWN，未配置 custom 返回空选项及错误。目录 9 个 ACP 插件加 custom、工具 25 个，正常关闭退出码 0 | 该检查未使用凭据，仍需完成 A2 真实请求验证 |
| 2026-12-16 / Codex / A1b | 收紧 ACP 关闭结果检查后，修正 session-codemode.test.ts 中两个会话共用一个 ID 且缺少 close 的测试桩，增加两个独立释放回执断言 | 定向 228 通过、1 跳过，类型与 diff 通过。bun run test:all 首个失败为 SessionToolBridge Pi Code Mode 的协议层 off 用例，E_ACP_CLOSE。保留正式环境的失败判定 | 全仓结束后加入该测试复跑定向与完整门禁 |
| 2026-12-16 / Codex / A1b | 确认两个 Code Mode 会话均取得独立释放回执 | 前一轮全仓 1747 通过、8 跳过、1 失败，仅上项。加入 session-codemode.test.ts 后 bun test --timeout 20000 定向 23 文件 233 通过、1 个手动测试跳过 | 复核完整门禁结果和进程 |
| 2026-12-16 / Codex / A2 | 独立分支 work/agent-lifecycle 接续 0c67829。验证副本与工作树 42 项变更逐字节一致，随后只追加台账。两个目录无本轮残留进程 | 依次通过 bun test --timeout 20000（23 文件 233 通过、1 跳过）、bunx tsc -b --force、git diff --check、bun run test:all（315 文件 1748 通过、8 跳过、0 失败）、bun --filter @lexdistill/web build 和 bun install --frozen-lockfile --ignore-scripts（766 项无变化）。跳过联网新闻 3、桌面窗口 4、需单次授权的真实 ACP 1。Web 大分块警告仍在。未验证真实代理、安装包或存量库升级 | 获本次真实调用授权后验证交互、批任务与中断。默认插件需 bunx 及缓存或下载条件。D1 保留外部调用未决对账，H1 未触发 |
| 2026-12-16 / Codex / A2c | 按用户要求通过 acp-client 的 codex-native 测试 GPT-6 Luna，取代 ChatGPT 桥接路径 | 本机 CLI 0.177.4，SDK 0.4.9 原生 connect，account/read 为 chatgpt，model/list 共 16 项，包含精确 gpt-6-luna 和单独的自动路由项。未发消息，断开后 isConnected=false | 切换模型入口和旧偏好，使用精确 ID 做一次隔离真实测试 |
| 2026-12-16 / Codex / A2c | 统一工厂和目录切换 codex-native。本机签入 ChatGPT，经生产 createRuntimeClient 与 SessionToolBridge 向精确 gpt-6-luna 发 1 条合成请求，临时会话、只读工作区 | 定向首测 10 失败，切换后 6 文件 27 通过。原生模型选项为 gpt-6-luna，7.412 秒 end_turn，输出以正确的 95 结尾。MCP accepted 但调用记录为 0，随机码校验未通过，不能认定工具可用。close 成功且断开，SDK 日志报告 HTTP DELETE 时端点已停 | 通过原生工具清单和定向回调定位，不自动重发模型请求 |
| 2026-12-16 / Codex / A2c | 隔离原生会话的 MCP 发现与工具链路，用 SDK requestAgent 定向调用 luna_check，未再发模型请求 | 两次独立定向回调均收到一次随机码。复核 initialize、GET、tools/list、tools/call、DELETE 均 HTTP 200。先关闭会话和客户端再停测试端点，断开后 isConnected=false。工具发现可能晚于 createSession 返回 | 补齐旧偏好迁移，并核对原生首轮发前发现。模型自主工具调用仍待单次复测授权 |
| 2026-12-16 / Codex / A2c | 前端模型与思考档位迁移旧槽位，已有原生偏好优先，保留会话 ID。原生交互有工具时等本次端点 tools/list，5 秒内未发现则失败，不发模型请求 | bun test --timeout 20000 runtime-routing.test.ts session-tool-bridge.test.ts chapter-driver.test.ts agent-runtime-select.dom.test.tsx chat-scope.test.ts turn-fixed-task-runtime.test.ts 首测缺少档位迁移和发现等待两项失败，修复后 29 通过 | 无提示词验证产品池选项、开关会话和关闭。复跑工程门禁 |
| 2026-12-16 / Codex / A2c | 产品入口的原生选项实测包含精确 gpt-6-luna、low/medium/high/xhigh/max。使用空白测试会话观察到首次 tools/list 后才返回。原生工具多轮验证前不沿用旧桥的词汇讲解白名单。更新架构及原生恢复手动测试 | 固定任务能力测试先有 2 项不符，修复后定向 26 文件 246 通过、1 个真实多轮测试跳过。实测会话 close、关池均返回，快速停 HTTP 监听可出现 SDK 异步 DELETE 失败，未确认远端清理 | 验证编译入口、完整门禁及进程。补充多轮工具需单次授权 |
| 2026-12-16 / Codex / A2c | 在 PATH 无 bunx 的临时工作区启动 Linux sidecar，真实登录只查询选项，学习库和台账独立 | bun run build:sidecar 首次下载 PDF 组件 E_RUNTIME_DOWNLOAD，复用同副本 test:prepare 已核验的固定版本 manifest、node_modules、pdfium 后经标准加载校验并构建通过。运行时首项 codex-native，目录不含旧桥。模型 16 项且 Luna 档位 5 项，旧 ID 读取相同选项，未配置 custom 明确拒绝，shutdown 退出 0 | 核对工程门禁，安装包与真实工具多轮仍待验收 |
| 2026-12-16 / Codex / A2c | 复查教材导入时定位到旧会话测试污染全局偏好和教材正文未传递全局运行时两处问题。恢复测试前状态，导入测试通过真实偏好 merge 迁移，发请求时显式传生效的运行时 | 全仓首轮 1748 通过、8 跳过、2 失败。首个为教材导入保存失败重试后模型显示丢失，另一个为提交时模型缺失。补测 runtimeId 首次得到 undefined，修复后 chat-scope.test.ts 与 textbook-import-flow.dom.test.tsx 14 通过，覆盖旧 ID 迁移及全局 OpenCode 选择 | 重跑统一工程门禁 |
| 2026-12-16 / Codex / A2c | 补齐 StartPipelineJobVars.runtimeId，和 Gateway 教材任务入参校验、真实 JSON 请求一致 | 定向 27 文件 255 通过、1 手动跳过。bunx tsc -b --force 首次暴露 TS2353，旧展开写法未检出 Web 请求类型缺失字段 | 修复后按顺序复测 |
| 2026-12-16 / Codex / A2c | 独立 HOME、合成凭据、本机回环空端点，验证自定义供应商在 native 下的隔离配置 | Responses 模式会话中读回 local-test 并成功关闭。chat 模式 CLI 0.177.4 报 wire_api chat 不受支持，尝试默认配置，建会话 ACP_PROTOCOL_ERROR。未发模型请求 | 拒绝不兼容配置，不隐式切换协议或用户登录，保存界面说明 Responses API 要求 |
| 2026-12-16 / Codex / A2c | 设置界面明确新端点须支持 Responses API。旧 chat 文件保留并标记待更新，启动前拒绝，保存接口拒绝隐式协议及空密钥 | 修复教材参数后六项门禁通过（全仓 1750 通过、8 跳过）。追加供应商校验首测 2 失败，修复后 provider-settings.dom、session-tool-bridge、runtime-options 共 15 通过。合成凭据测试确认 Responses 读回隔离模型并关闭，chat 在启动前返回 E_PROVIDER_PROTOCOL | 复跑包括供应商在内的门禁。未向外部供应商发送请求 |
| 2026-12-16 / Codex / A2c | 最终验证 48 个改动文件与隔离副本逐字节一致，随后仅追加台账。无本轮目录下残留进程。Linux sidecar 再测 16 个模型、Luna 5 个档位，旧协议保存 HTTP 400 且未写入，退出 0 | 按序通过 bun test --timeout 20000（28 文件 256 通过、1 跳过）、bunx tsc -b --force、git diff --check、bun run test:all（315 文件 1750 通过、8 跳过、0 失败）、bun --filter @lexdistill/web build 及 bun install --frozen-lockfile --ignore-scripts（766 项无变化）。跳过联网新闻 3、桌面窗口 4、手动 ACP 1。Web 大分块警告仍在。真实模型仅发 1 条，单轮工具校验未通过 | A2 待单次授权复测模型主动调用、多轮工具恢复、批处理和中断。复核快速退出时 HTTP DELETE 回收。未验收安装包和真实自定义端点。 |
| 2026-12-16 / Codex / A2c | 接续 c681b08，用户同意追加 1 条 GPT-6 Luna 合成请求。准备在同一回合验证模型先取随机码，再交回校验并读取回执 | CLI 0.177.4 已登录 ChatGPT，隔离副本冻结安装、test:prepare 成功 | 等待 tools/list 完成，核对调用记录、终态和资源回收。不追加第二条提示词 |
| 2026-12-16 / Codex / A2c | 新增可单独授权的 native-luna-probe.test.ts，通过生产 createRuntimeClient、SessionToolBridge 和 ToolRegistry 验证一次真实回合内的两步随机码挑战 | 本次授权的 1 条已用。默认跳过及类型检查通过。LEXDISTILL_LUNA_PROBE=1 bun test native-luna-probe.test.ts 真实首测失败。精确 gpt-6-luna、ChatGPT、low、原生临时只读会话，tools/list 1 次，11.473 秒 end_turn，收到 luna_check 创建事件，网关执行 0 次，回复 UNAVAILABLE。close 成功、isConnected=false、HTTP DELETE 200 | 保持固定工具门禁关闭，排查模型请求与网关之间的处理。未经新授权不追加模型请求 |
| 2026-12-16 / Codex / A2c | 使用空 HOME、合成密钥、正式 SDK 和 CLI 0.177.4，将兼容 Responses 的本机回环服务固定返回一次函数调用。未请求外部模型 | 同一调用在无工具标注时返回 MCP tool call requires approval, but approval policy is never，原生事件 failed、网关 0 条。仅给合成 READ 工具补 readOnlyHint 后真实 HTTP tools/call 200、completed、网关 1 条。定位为会话桥未透传权限元数据，该结论来自受控复现 | 给真正只读工具增加标注，混合与写入工具不放宽审批。原生实测需再次单独授权 |
| 2026-12-16 / Codex / A2c | SessionToolBridge 和手动恢复测试端点按 ToolDefinition.permission 发布 readOnlyHint。Pi Code Mode 仅在全部工具均为 READ 时标为只读 | 新增单测修复前未见只读标注，修复后 bun test session-codemode.test.ts session-tool-bridge.test.ts native-luna-probe.test.ts 共 11 通过、1 手动跳过，覆盖 WRITE、SENSITIVE、DESTRUCTIVE 与混合组。正式 CLI 对合成模型响应执行真正工具 1 次、HTTP 200。一次快速断开出现 Tokio sink cancelled，需复核退出 | 验证受控多步调用、写入审批语义及退出。追加外部调用待单次授权 |
| 2026-12-16 / Codex / A2c | 章节驱动按活动线程、回合、租约和本章工具清单处理 native 单次审批，仅接受无输入字段的 MCP 工具确认。 | 新增测试先因缺少回调失败，修复后 chapter-driver 8 通过，覆盖错误工具与取消。 | 用本机合成 Responses 和正式 CLI 验证章节审批，再检查对话路径。 |
| 2026-12-16 / Codex / A2c | 使用正式 SDK、CLI 和 AcpChapterDriver 对接本机合成 Responses 服务，单章合成 WRITE 工具通过原生单次审批。 | tools/list、tools/call 与 DELETE 均为 HTTP 200，网关执行 1 次，end_turn，closeErrors 为空，未调用外部模型。 | 验证会话池复用既有审批策略，按活动端点隔离。 |
| 2026-12-16 / Codex / A2c | 对话池将 native MCP 确认交回会话审批。仅限本线程已发现、仍有效的 SERVER READ/WRITE 工具；外部、敏感和未知工具拒绝。修复审批结果流暂停时中断后仍输出终态。 | 初测未接回调，接入后复现中断残留事件。修复后 chapter-driver 9 通过，覆盖用户拒绝、常规写入、取消与跨作用域。 | 验证生产会话池接入本机合成服务、实际中断和完整门禁。 |
| 2026-12-16 / Codex / A2c | 正式 CLI 与生产 AcpAdapterPool 接本机合成服务，工具审批按 on-request 发出并单次接受。 | bunx tsc -b --force 通过；APPROVAL_REQUESTED → APPROVAL_RESOLVED → tools/call 200 → COMPLETED，1 条记录。close 返回成功但稍后 DELETE 404，网关先撤销。 | 保持立即撤权，仅为已成功释放的同一端点确认迟到的 DELETE。 |
| 2026-12-16 / Codex / A2c | 成功排空和关闭后记录至多 64 个 token 与 MCP 会话 ID 的联合摘要。30 秒内只响应匹配的迟到 DELETE，不处理工具请求。 | 回归先 404，修复后 session-tool-bridge 5 通过。正式 CLI、对话池、脚本化本机 Responses 在同一回合内执行合成 WRITE、READ 各一次，审批一次，verified=true，COMPLETED，close 成功，DELETE 200。未测试真实 Luna 修复后的行为。 | 验证中断时 HTTP 请求终止及会话清理，执行工程门禁。 |
| 2026-12-16 / Codex / A2c | 正式 CLI 和生产会话池发起请求后，由本机合成 Responses 服务挂起连接，随后调用会话 interrupt。 | 上游 HTTP 请求收到 abort，interrupt 返回成功、流 done、工具记录为空、close 成功、DELETE 200。此验证未请求 ChatGPT。 | 按手册顺序执行门禁。 |
| 2026-12-16 / Codex / A2c | 正式 CLI、生产 AcpChapterDriver 同时持有两个 Worker，各自绑定独立 MCP 端点。仅在本机模拟 Responses，挂起首个请求并取消它。 | 两个请求均已到达服务，首个连接 abort 且回执 cancelled，第二个 end_turn。两端工具执行分别 0 和 1，两个 DELETE 200，closeErrors 为空，验证进程退出 0。 | 真实模型的主动调用与批任务仍待单独验证。 |
| 2026-12-16 / Codex / A2c | 补充原生审批与手动验证说明，并以生产对话池在本机合成响应下拒绝一次 WRITE。 | CLI 收到 user cancelled MCP tool call，isError=true，网关记录 0 条，DELETE 200。脚本模型后续回复令回合正常结束，未把它当作写入证据。 | 完成最终校验，固定工具运行时白名单暂不扩大。 |
| 2026-12-16 / Codex / A2c | 分支 work/agent-lifecycle 的 10 个改动源码及测试文件与验证副本逐字节一致，另更新两份文档。工作树和验证目录无本轮残留进程。 | 按序通过 bun test --timeout 20000（25 文件 240 通过、2 手动跳过）、bunx tsc -b --force、git diff --check、bun run test:all（316 文件 1753 通过、9 跳过、0 失败）、bun --filter @lexdistill/web build 和 bun install --frozen-lockfile --ignore-scripts（766 项无变化）。跳过联网新闻 3、桌面窗口 4、手动模型 2。Web 大分块警告仍在。 | A2c 待单次授权复测修复后的 gpt-6-luna。另需多轮恢复、真实批处理和中断证据。D1 跨重启未决请求保留，H1 未触发，未验收安装包。 |
| 2026-12-16 / Codex / A2c | 接续 402e293，获准用 1 条合成请求验证修复后的 ChatGPT 原生 Luna。 | 独立副本冻结安装与 PDF 组件验证通过。CLI 0.177.4 已登录 ChatGPT。 | 执行单轮挑战，记录工具实际调用与清理结果。 |
| 2026-12-16 / Codex / A2c | 执行授权的 1 条真实请求。ChatGPT 账户、codex-native、gpt-6-luna low、临时只读会话。 | 单轮测试失败。9.820 秒 end_turn，发现 1 次，两次工具均真实到达网关，依次为 luna_check 和 luna_verify 且均返回 ok。传码相等断言失败，最终回执未匹配。close 成功、断开、DELETE 200。 | 检查参数与返回值传递，区分网关执行成功与挑战通过。未追加外部请求。 |
| 2026-12-16 / Codex / A2c | 使用临时空 HOME、合成密钥、正式 CLI 和 AcpAdapterPool，先调用工具并关闭，再用 restore-only 打开同一线程并重新调用。 | 两次 tools/list 和 tools/call 200，线程 ID 相同，第二次调用进入新 token，两个 DELETE 200。响应体内的 JSON 位于 MCP content[0].text，未观察到 code 变动。真实传码失败原因尚不确定。 | 让原生验证明确读取 MCP 文本中的 JSON，拒绝无效传码，区分新会话与严格恢复。 |
| 2026-12-16 / Codex / A2c | 为 AcpAdapter 的 restore-only 增加防线。返回线程必须匹配且 openReport.sessionRestored 明确为真，否则关闭未绑定句柄，不配置模型，不发请求。显式 restore-or-create 仍按原语义提示。 | acp-session-config 首测误收新线程，修复后 13 通过。生产对话池与正式 CLI 在本机合成服务复测，严格恢复通过，两个端点各执行 1 次。 | 改进真实探针，验证模型处理 MCP 文本、恢复后新端点和工具回执。 |
| 2026-12-16 / Codex / A2c | 原生探针明确要求先解析 MCP content[0].text 内 JSON，错误传码返回失败。增加可选 resume 模式，只有首轮严格通过才关闭并恢复同一线程，换端点后用上轮回执执行一次内存写入，核对新确认码。 | 默认离线测试 1 通过、1 跳过，断言错误码、错误回执和重复提交均被拒绝。 | 验证本机合成完整流程和类型检查。未经单独授权不运行外部模式。 |
| 2026-12-16 / Codex / A2c | 用本机 Responses 和正式 CLI 受控运行新版探针。修正模拟服务误选调用 ID 的问题，探针改为 HTTP 服务正常收尾。 | 故意传错值时 luna_verify 失败且第二回合未发。严格恢复原线程时，服务确实收到前次回执，三次调用、两次回执校验均通过。提前等待 DELETE 超时，改为断开客户端后核对，两次 DELETE 200。单轮模式也通过。脚本响应不代表真实模型验证。 | 保留真实能力门禁，核对产品路径并执行门禁。 |
| 2026-12-16 / Codex / A2c | WebSocket 只绑定连接和用户，回合处理器按实际通道、用户及规范化运行时校验历史线程。明确续接时使用 restore-only。引擎返回其他归属的已知线程时先关闭，不挂载、不发送、不覆盖历史。 | 新增用例修复前 2 失败，修复后 agent-streaming、acp-conversation-ledger 与 gateway-websocket 共 32 通过，覆盖旧 ChatGPT ID 迁移、上下文推断通道、拒绝未知与错误归属及历史不变。 | 执行工程门禁并复核本轮资源。 |
| 2026-12-16 / Codex / A2c | 运行第一轮定向门禁，排查旧测试跨用例共享会话台账。 | 243 通过、2 跳过、1 失败。turn-summary 的“含例句脚手架”用例和其他通道共用 mock-thread-001 及磁盘台账，触发新归属保护。 | 改用逐例独立内存台账，保留产品归属限制和断言。 |
| 2026-12-16 / Codex / A2c | 隔离 turn-summary 和 agent-streaming 的模拟台账。 | 复测定向 25 文件 244 通过、2 手动跳过，类型检查与 diff --check 通过。 | 审查端点归属冲突时的释放方式。临时会话的常规 close 可能调用 delete，冲突时必须仅解绑，不得归档其他人的线程。 |
| 2026-12-16 / Codex / A2c | AgentSession.close 支持保留线程。仅当归属冲突时，临时会话也只撤权、解绑，避免调用 SDK delete 归档原线程。普通临时会话仍按原策略清理。 | 新增网关和适配器断言首测 2 失败，修复后 agent-streaming 与 acp-session-approval 共 43 通过，重复 close 也不会触发 delete。 | 以最终源码重新完整执行门禁。 |
| 2026-12-16 / Codex / A2c | 记录中途全仓结果。验证目录运行期间同步了新测试，运行进程仍缓存修改前的适配器，不能用本轮结果验收。 | 1757 通过、9 跳过、1 失败，失败项为 closes without archiving an unverified thread。单独新进程已通过相同用例。 | 另存首轮日志，最终门禁期间不再同步源码。 |
| 2026-12-16 / Codex / A2c | 最终 12 个变更文件与固定验证副本逐字节一致，之后只追加交接记录。工作树与验证目录无本轮残留进程。 | 按序通过定向测试（25 文件 245 通过、2 手动跳过）、bunx tsc -b --force、git diff --check、bun run test:all（316 文件 1758 通过、9 跳过、0 失败，含防误归档）、bun --filter @lexdistill/web build、bun install --frozen-lockfile --ignore-scripts（766 项无变化）。跳过联网新闻 3、桌面窗口 4、手动模型 2。Web 主包约 2.68 MB。 | 下一项在单次授权下运行新版 Luna 挑战，需明确单轮或恢复模式。真实批处理与中断尚未验证。暂不扩大固定工具白名单，不宣称已交付。D1 未决请求仍需对账，H1 未触发。 |
| 2026-12-16 / Codex / A2c | 接续 ba357ed。用户已授权本项目后续真实模型测试，无需按每条提示词重复征询。仅在隔离目录使用合成数据，不改系统或其他工作区的权限。 | 已核对 CLI 0.177.4 登录 ChatGPT，固定依赖与 PDF 组件准备通过。 | 执行真实原生恢复挑战，再用生产路径验证批任务、取消及隔离。 |
| 2026-12-16 / Codex / A2c | 使用 ba357ed 的 LEXDISTILL_LUNA_PROBE=resume，已登录 ChatGPT，codex-native，精确 gpt-6-luna low，完整执行两条真实请求。 | 首轮 11.619 秒，luna_check → luna_verify，随机码及回执均匹配。关闭后严格恢复同一线程并换端点，第二轮 14.002 秒，luna_save 保存前次回执一次，确认码匹配。均 end_turn、各发现 1 次、两次 DELETE 200，客户端已断开，测试退出 0。 | 验证真实词汇工具链、临时库写入和取消，以及教材任务。 |
| 2026-12-16 / Codex / A2c | 新增原生教材手动集成测试。使用真实 executeTextbookPipeline、AcpChapterDriver、教材 MCP 路由和内存 SQLite，合成一课日语，禁用模型重试。 | ChatGPT gpt-6-luna low 18.192 秒，实际调用 write_exercises、write_grammar、write_vocabulary，整章 done。读回 2 词、1 语法、1 练习。重开已完成章节未再次发现或调用工具，统计不变。DELETE 200，任务端点撤销后 404，13 个断言通过。 | 用实际词汇任务验证固定工具能力和会话取消。 |
| 2026-12-16 / Codex / A2c | 经生产 GatewayServer 和 CLIENT_TURN_INTERRUPT 中断真实 Luna 回合。首次 AGENT_TEXT_DELTA 后按通道与回合 ID 停止。 | 真实 gpt-6-luna low，2.070 秒确认中断。1 文本增量、1 流终态、INTERRUPTED，通道释放、台账没有部分回答。测试 6 断言通过。 | 修正词汇入口缺少目标信息的问题，经真实任务与临时库验收固定工具门禁。 |
| 2026-12-16 / Codex / A2c | 按已通过的两轮真实调用、写入及章节验证将原生 ChatGPT 加入固定任务能力集，默认路由按已解析的运行时校验。开始真实 vocabulary.explain 验证。 | 门禁修改前 E_RUNTIME_TOOLS_UNSUPPORTED。修改后已实际保存 1 条全局词汇讲解，版本 1，旁词版本 0、教材行未改。测试末项错误假定新库闪卡为零，实际 4 张。独立新建内存库确认初始即 4 张。 | 改为比较调用前后完整卡片记录，打通词汇目标参数并验证提交回执。 |
| 2026-12-16 / Codex / A2c | 增加全局词或教材行的结构化目标。网关校验所有者，按连接通道限制 context 和 submit，拒绝错目标、错任务、重复和并发提交。模型口头说已保存而没有成功提交时返回 E_VOCABULARY_NOT_SAVED。 | 新增断言首测缺少实现，修复后词汇、路由及固定任务测试 10 通过。跨用户教材行不发提示词，并发提交只落库一次。 | 接入桌面端生成按钮和回合处理器，在真实 Luna 下分别验证两个目标。 |
| 2026-12-16 / Codex / A2c | 桌面端生成按钮传递结构化目标，网关拼装权威参数并在提交回执前暂缓显示正文。普通追问沿用流式输出。 | bunx tsc -b --force 通过。真实 GatewayServer 固定任务在 20.55 秒内完成，AI 讲解读回非空，所选全局词版本 1，旁词及教材行版本 0；所有闪卡与调度字段逐项比对未变。 | 验证只传教材行 ID 的任务及中断确认状态。 |
| 2026-12-16 / Codex / A2c | 仅以教材行 ID 启动原生词汇讲解，网关联表核对所有者、全局词及语种。 | 真实任务 23.23 秒完成，教材行学习版本 1、AI 讲解非空。全局两个词版本均为 0，所有卡片与 FSRS 字段未改。 | 将词汇写入约束限制在词汇模块，并补强跨会话任务隔离与并发测试。 |
| 2026-12-16 / Codex / A2c | 将生成约束移入词汇模块的 context 与 submit 工具，其他工具直接走原注册表。任务 ID 绑定用户与会话，在途提交加锁，失败释放，成功消费。 | 通过注册表直调时旧版本并发提交两次，跨会话用例初版误传已过期 ID，改用当前任务验证。修复后 3 文件 10 通过，80 个断言。 | 复测真实模型和 Web 调用入口，执行工程门禁。 |
| 2026-12-16 / Codex / A2c | 通过词汇注册表正式执行复测。 | 强制类型检查通过。gpt-6-luna 经 Gateway、MCP 与词汇模块在 24.34 秒内完成指定全局词讲解，版本 1，其他条目与完整闪卡未改。 | 复核教材行与中断回执，冻结源码执行门禁。 |
| 2026-12-16 / Codex / A2c | 复测教材行目标并移除桌面端正文里重复的模型指令和教材行 ID，目标经协议字段传递。 | 正式网关、真实 Luna 经词汇注册表保存教材行，24.67 秒，7 个断言通过，包括全局词版本不变和所有卡片比对。 | 运行 DOM 回归及最终网关中断验证。 |
| 2026-12-16 / Codex / A2c | 桌面全局词与教材行生成入口已用 DOM 验证，真实中断补上 INTERRUPT_ACK 内容断言。 | DOM 3 通过，已有 ContentExamples key 警告。真实 Luna 2.074 秒中断，确认 ACK、唯一 INTERRUPTED 终态、仅一条增量、通道释放和无残留历史。累计 10 条真实合成提示，含传码恢复 2、单章 1、中断 2、词汇 5，不涉及学习库。 | 执行完整工程门禁。 |
| 2026-12-16 / Codex / A2c | 执行第一轮门禁，修正 Web 测试的网络替身类型。 | 31 文件 257 通过、5 手动跳过，随后 bunx tsc -b --force 报 TS2352，测试 fetch 缺 Bun 的 preconnect 方法。 | 保留原 preconnect 签名，重新按序运行六项门禁。 |
| 2026-12-16 / Codex / A2c | A2、A2c 按真实交互、恢复、工具读写、单章批任务和中断回执验收。24 个变更文件与验证副本逐字节一致，此后仅更新台账。开发与测试目录无本轮常驻进程。 | 按序通过定向 bun test --timeout 20000（31 文件 257 通过、5 手动跳过）、bunx tsc -b --force、git diff --check、bun run test:all（318 文件 1760 通过、12 跳过、0 失败）、bun --filter @lexdistill/web build 及 bun install --frozen-lockfile --ignore-scripts（766 项无变化）。跳过 5 项手动模型、3 项联网新闻和 4 项窗口测试。Web 有大分块警告，DOM 有 ContentExamples 列表 key 警告。 | D1 保留跨重启后未决外部请求对账，暂不引入 Pi Durable。H1 无跨进程状态所有权需求，未触发。原生验证仅覆盖指定环境与 gpt-6-luna low，其他模型、真实外部供应商和安装包尚未验收。 |
| 2026-12-16 / Codex / D1 | 增加三组独立 Bun 进程退出与重启测试，使用临时 SQLite、合成课文和可计数的池驱动，覆盖强制重新提取。 | 基线 bun test chapter-recovery.integration.test.ts 三项均失败。发送前退出产生两个导入任务。已发送和整章已提交后退出各观察到两次 ask。 | 增加发送前持久登记、任务复用及整章原子提交。 |
| 2026-12-16 / Codex / D1 | 完成 v002 前向迁移，新增章节请求表和 Drizzle 声明，按教材、章节保存任务、输入摘要、尝试号和状态。未修改 v1 建表基线。 | bun test migrations-catalog.test.ts schema-consistency.test.ts 7 通过，覆盖带正文 v1 升级、重复初始化、字段顺序和旧库备份。 | 接入导入及章节事务，验证撤回新版仍能读取既有内容。 |
| 2026-12-16 / Codex / D1 | 已在教材流水线接入 SQLite 对账。目录与导入任务同事务建立，按输入摘要复用 processing 任务，发送前检查次数并登记 pending。整章事务按任务和尝试标识写入 committed。未确认停止或拒绝的 Promise 不重发。 | bun test --timeout 20000 覆盖 chapter-recovery、lesson-content-transaction、submission-correction、agentpool-failure-isolation、pdf-file-flow，36 通过。独立进程三种退出后均只有一次 ask 和一个任务，未决场景零章节写入。 | 验证未决记录查询与人工处置、迟到写入、故障回滚及旧版读取。 |
| 2026-12-16 / Codex / D1 | 增加按教材所有者查询未决章节与按任务、章节、尝试三重匹配放弃结果的接口。拒绝运行中、跨用户和过时确认，放弃不触发发送。限制提交失败后的模型重试仅用于可修正的校验错误。 | chapter-recovery 故障用例首测缺少接口，SQLite 触发器异常被通用错误分类后竟发送 3 次。修复后两项 25 个断言通过，登记失败零次、写库失败一次且学习资产全部回滚。 | 接入桌面待确认提示，验证重启读取与原生模型。 |
| 2026-12-16 / Codex / D1 | 桌面导入页复用现有 Dialog、Button 和 TanStack Query，显示请求时间、章节及重复计费风险。用户可保留待确认，或明确放弃后手动启动。 | textbook-import-flow.dom 首测无入口，接入后 10 通过、86 断言，含保留、精确确认、刷新和无自动重发。 | 检查实际 GPT-6 Luna 写入及数据库重开，故障覆盖后执行全仓门禁。 |
| 2026-12-16 / Codex / D1 | D1 独立进程恢复与撤回验证。保存后用 0b5a5e7 原版 storage-sqlite 重新打开升级库。 | 本机单次恢复含 Bun 启动，发送前 569 ms、已发未知 550 ms、事务后 556 ms，累计各 1 次派发。旧版可读 1 个就绪章节、1 词和 1 题。仅验证旧版读取，旧版无派发保护。 | 检查原生试验和受控取消、耗尽预算场景。 |
| 2026-12-16 / Codex / D1 | 真实 ChatGPT 经 @yitom/acp-client 内置 codex-native 调用 gpt-6-luna low，合成单章持久化到临时库并关闭重开。 | LEXDISTILL_LUNA_PROBE=chapter 的 native-luna-chapter.test.ts 通过 14 断言。21.288 秒，3 个写工具、2 词 1 语法 1 题。重开后 committed 且 attempts=1，再次进入未重新发现工具或发起提取。 | 受控取消、预算和工程门禁。未对真实计费中的进程强退。 |
| 2026-12-16 / Codex / D1 | 任务最终检查点写失败时直接返回错误并保留 processing，避免二次更新为 failed 使原子提交回执失去恢复身份。增加停止确认、迟到结果与重启预算测试。 | 首测最终检查点失败后强制重试会派发 2 次，修复后 chapter-recovery 四项 19 断言通过，确认取消为 settled，未确认保持 pending，重启不重置次数。 | 执行定向、类型、全仓、构建及冻结安装门禁。 |
| 2026-12-16 / Codex / D1 | 组合门禁中复现 Base UI 在无 DOM 时提前缓存布局钩子，收拢三个对话框测试共用的隔离进程入口。 | 首轮与等待弹窗后复测均为 330 通过、5 跳过、1 失败，失败项 keeps an uncertain request until confirmed and never restarts extraction automatically。独立 DOM 环境后定向 41 文件 331 通过、5 手动跳过。 | 继续类型、全仓、构建和干净环境验证。 |
| 2026-12-16 / Codex / D1 | 使用项目 build-sidecar.ts 的 CSS、CodeMode 内联插件编译合成章节驱动，空 PATH、独立 HOME 与 SQLite 下重放三个退出点。 | 直接 bun build --compile 因 css-tree 动态 patch.json 缺失启动失败。复用项目插件后各派发一次，恢复 2209、621、508 ms，依次 committed、pending、committed，词条数 1、0、1，三库 integrity_check 和 foreign_key_check 通过。 | 仅覆盖隔离的 Linux 测试二进制，未验收 Tauri 安装包。完成全仓门禁。 |
| 2026-12-16 / Codex / D1 | 调整独立测试子进程的冷启动限时至每进程 25 秒，两进程用例总限时 60 秒。增加任务完成数、尝试次数、完整性和外键断言，产品超时未改。 | 首次全仓 1770 通过、12 跳过、1 失败，reopens the same forced import after exit at before 在 8184.79 ms 收到测试自设 8 秒限时的 SIGTERM（143）。未见验证目录 live-dev，主机一分钟负载 15.66，其他两组恢复通过。 | 从定向测试起重跑统一门禁。 |
| 2026-12-16 / Codex / D1 | D1 已完成。[章节请求与回执](agent-runtime.md#章节请求与回执)及架构已回写。work/agent-lifecycle 接续 0b5a5e7，33 个变更文件与独立验证副本逐字节一致，此后仅更新台账。两个目录均无本轮遗留进程。 | 依次通过 bun test --timeout 20000（41 文件 331 通过、5 跳过）、bunx tsc -b --force、git diff --check、bun run test:all（319 文件 1771 通过、12 跳过、0 失败，142.15 秒）、Web 构建及 bun install --frozen-lockfile --ignore-scripts。构建提示部分分块超过 500 kB。真实章节另行通过。 | H1 未触发，Gateway 仍为唯一状态所有者。不引入 Pi Durable 或 Chord。下一项 L1 先验证旧档案升级和恢复，完整安装包另验。 |
| 2026-12-16 / Codex / L1 | 接续本地 febb2c8，在独立副本准备 L1。检查旧档案、HTTP / WS 更新、语种镜像和今日计划。 | 开发分支干净，主工作区另有 README 和用户指南修改，未动。冻结安装及 test:prepare 通过。发现语言切换覆盖既有目标、主表回填漏新词数和过滤条件、远端保存失败仍报成功。 | 先做 L1a 旧档案升级和恢复，再做 L1b 桌面目标、L1c 今日活动。 |
| 2026-12-16 / Codex / L1 | L1a 完成 v003 按语种保存交流开关、可空目标分和考试日期，补全主档案回填。同步主表与语种行使用同一事务。HTTP 校验、WS 共用协议，目标调整保留实际水平和历史。 | 首测丢失词级过滤并接受跨语种目标。修复后测试夹具直接复制主库遗漏 WAL，改用正式 exportDatabaseSnapshot。profile-goals、drizzle-learner-repository、migrations-catalog、schema-consistency 和 gateway-websocket 共 27 通过，含 v2 备份重开、语种隔离与注入失败回滚。 | 接入桌面档案和准确保存反馈。 |
| 2026-12-16 / Codex / L1 | L1b 修复档案缓存与首次引导，按服务端完整档案更新，切换时不再写入默认考试目标。保存失败和空回执均返回失败。 | profile-language-sync 首测 2 项失败，修复后 6 通过、17 断言。其他语种的当天完成数不再继承。 | 完善目标表单和语种独立草稿，验证交互。 |
| 2026-12-16 / Codex / L1 | L1b 完成语种档案切换、IELTS、日常交流兼考试、目标分和日期编辑。保留已有 UI 组件，用 BeUI CLI 获取 Input 后按项目主题裁掉动效依赖。 | profile-language-sync、onboarding、profile-goals 13 通过，类型检查通过。独立 language-goals.dom 测试通过，模拟切至已存日语 N2，验证原水平、目标分和配额，网关拒绝时弹窗保留，成功才关闭。 | 进入 L1c，复用当日计划，离线启动、调整与恢复。 |
| 2026-12-16 / Codex / L1 | L1c 在 daily_study_plans 增加 v004 warmup_json。按语种、日期和目标冻结本地原创交流及阅读题，保存题目、答题记录、反馈、暂停与版本。网关独立判定，不计为考试成绩或技能掌握。 | daily-warmup.integration 首测缺少今日活动。接入后 8 文件 83 通过，验证答题、跨用户拒绝、过时版本、换题、时长、暂停和重开，旧计划与教材进度保留。 | 接入今日页面并执行交互回归。 |
| 2026-12-16 / Codex / L1 | 今日页接入本地短练习，支持 2、4、6 分钟，按目标练生活回应或阅读。题目明确来源与完成条件，保留回答和解释。 | daily-warmup.dom 使用真实 Query、Gateway 和 SQLite。首测未等换题回执就提交，版本校验拒绝。测试改为逐次等待界面显示已确认状态，11 断言通过。 | 完整门禁和升级恢复复核。 |
| 2026-12-16 / Codex / L1 | 修复 G5 持久层反向依赖，将短练习选题与状态变换放进 learning-progress/domain，持久化层仅负责归属和事务。 | 首次定向 181 通过、1 失败，gateway module boundaries (G5) 检出 R4 persistence → application。移动纯逻辑后 21 文件 182 通过，935 断言，未放宽规则。 | 复核真实 v2 库升级、全仓门禁。 |
| 2026-12-16 / Codex / L1 | 额外从 febb2c8 原版 storage-sqlite 创建 v2 磁盘库，用其 exportDatabaseSnapshot 导出 WAL 一致性备份。独立升级原库和备份。 | 两库均达到 v4，语种行优先于旧主表镜像。日语 290 次和英语 82 次复习、原目标、未设分数与旧计划已完成记录均保留，integrity_check 和 foreign_key_check 通过。仅使用合成数据。 | 全仓与构建收尾。 |
| 2026-12-16 / Codex / L1 | L1a–c 已完成。work/agent-lifecycle 从 febb2c8 继续，40 个文件与隔离副本逐字节一致，之后仅回写本台账。开发和验证目录无本轮常驻进程。 | 依次通过定向测试 21 文件 182 项、bunx tsc -b --force、git diff --check、bun run test:all（323 文件 1778 通过、12 跳过、0 失败，88.61 秒）、Web 构建及 bun install --frozen-lockfile --ignore-scripts。分块超过 500 kB 提示保留。 | 短练习时长仅作用于本地短练习，不计正式考试成绩。未验收完整安装包。L2 先选一篇真实日语新闻，核对来源、练习、随问、纠错与重启复测，再走教材。 |
| 2026-12-16 / Codex / L2 | L2a 阅读来源核对。内置模拟新闻移回本地分类并去掉占位链接，旧记录按种子 ID 兼容读取。模板不宣称模型生成。原文摘录仅供当次阅读，重读显示 RSS 摘要。日语配题增加证据推断。 | 首轮 3 处红测覆盖种子来源、本地模板标注和推断依据。修改后 5 文件 42 通过、3 手动跳过，另开 LEXDISTILL_LIVE_NEWS=1 实测 NHK 成功 1 项。 | 本地分类保留历史 ai 路由键。接续整篇作答事务、重启复测和教材验证。 |
| 2026-12-16 / Codex / L2 | L2b 网关与 SQLite。v005 按学习者、篇目、轮次保存答案，后端按原题判分。复用同步学情和打卡写入，在立即事务内保存，限制其他用户只能读取本人和共享材料，新建篇目不覆盖旧 ID。 | 首轮 3 项失败包括事务、伪造总分和新协议。修复后阅读、旧库升级、画像和足迹 5 文件 28 通过。触发器拒绝打卡时成绩和指标均回滚，并发同轮相同答案只记一次，跨语种、异答和跳轮有覆盖。 | Web 端还需切换协议，补齐错题回看、隔日复测及教材验收。 |
| 2026-12-16 / Codex / L2 | L2c Web 整篇提交改为冻结轮次与逐题选项，校验返回的篇目、轮次和答案，成功后按网关分数反馈。随问带选项内容、出处和原句，新闻可引导同事复述。 | 两项 DOM 测试先红后绿，覆盖重选、失败重试同请求和重复点击。预检 tsc 发现测试断言联合类型与随问正确答案可空，已分别收窄并保留原题键，待门禁复核。 | 接续跨日换题和教材。当前成绩在完成整篇时保存，未提交草稿仍属页面状态。 |
| 2026-12-16 / Codex / L2 | L2d 日语新闻推断错题保存独立复测。当天订正不清除错因。按现有 UTC 学习日隔日开放一条原创图书馆情境题，单独保存结果，不增加整篇完成数。Web 按当前用户读写、展示上次选择与解析。 | 首测未返回 review 且触及默认 5 秒限制。补齐存储与路由后，隔离文件库关闭重开两次，跨日、提前答题、异用户、重复与冲突请求均通过。6 文件 19 项通过。 | 首版复测材料有限，尚未验证真实随问和教材。 |
| 2026-12-16 / Codex / L2 | L2e 在隔离 Gateway 以 codex-native、gpt-6-luna low 分别追问模拟新闻「予定」和教材「これ」。 | 两次真实独立会话均为 COMPLETED、source=agent，分别命中原词和同事追问或换伞练习。两项手动测试通过。上一步强制类型检查通过。 | 模型只接收自编样本，未发送第三方材料或用户记录。下一步教材随问入口与重启复测。 |
| 2026-12-16 / Codex / L2 | L2f 教材正式客观题等网关评分后再展示参考对照。题内追问带教材、章节、选项、解析和本课片段，保留作答。复用已有正式作答和修改链。 | 随问入口先红后绿。新增文件库验证初次因测试题缺难度与依据被系统拒绝，补齐真实字段后教材 3 文件全通过。验证错答重放只记一次、订正、重开后历史和同章另一道指示词题，独立 2 次、修改 1 次。DOM 听读为受控播放调用。 | GPT-6 Luna 对自编题的真实随问另测通过。尚需阅读 DOM 复测、实网贯通及统一门禁。 |
| 2026-12-16 / Codex / L2 | L2g 增加手动实网入口，阅读生成请求走结构化来源、语种及难度校验，原文链接仅呈现 HTTP(S)。 | LEXDISTILL_LIVE_NEWS=1 下通过真实 NHK 抓取 → Gateway 交卷 2/3 → SQLite 重开，原文摘录仅用于当次展示，恢复为 RSS 摘要，保留相同出处、日期和错选项。 | 本轮未向模型转发新闻。补齐 Web 听读和复测交互验证，跑工程门禁。 |
| 2026-12-16 / Codex / L2 | L2h 阅读工作台 DOM 覆盖重开后查看原错项、朗读与停播、独立复测及追问后保留原题。 | 受控 fetch 与 speechStudio 验证通过。复测只提交 1 次，原题未额外记分。本机没有 /dev/snd，未验证扬声器出声。 | 收尾复核持久化、跨日行为和工程门禁。 |
| 2026-12-16 / Codex / L2 | L2 已完成练习、随问、纠错和关库重开复测。v005 和阅读接口见[架构](architecture.md#阅读与教材复测)。交卷按单篇查询，共享列表与判分权限，事务内复核题目。43 个文件与固定副本逐字节一致，之后仅更新台账。 | 依序通过定向 30 文件 215 项、8 跳过，bunx tsc -b --force、git diff --check、bun run test:all（325 文件，1783 通过、15 跳过、0 失败，124.37 秒）、Web 构建、冻结安装 766 项无变化。保留混合导入及大分块提示。手动实测另计，最终代码复跑 NHK 交卷重开成功。开发与验证目录未见本轮残留进程。 | V1 核查原生音频输入输出和设备释放。本轮听读为受控调用，未验音频硬件或 Tauri 安装包。换题材料首版仅一条，未交卷草稿不跨重启。work/agent-lifecycle 接续 9b5e478，本机 master 另有 1b7fba1，未合并。 |
| 2026-12-16 / Codex / V1 | V1a 真实 ChatGPT 原生会话探测。固定 SDK 0.4.9，用临时只读会话选择 gpt-6-luna、另一已列出模型再切回。 | 第一次错误地从 handle.configOptions 读取切换结果，断言失败。该字段是打开时的快照，改读 setConfigOption 的新配置并逐次查询 handle.capabilities.audioPromptSupport 后通过，结果依次为 unsupported、supported、unsupported，未发送提示词。 | 禁止把 Luna 当成支持原音。补齐实际会话重验、支持侧合成信号及取消测试。 |
| 2026-12-16 / Codex / V1 | V1b 模型探测按运行时和模型返回原音四态。会话发送前重新读取能力，未知、不支持或无法转发均阻止发录音，文本入口独立可用。 | 首轮 runtime-options 与 acp-session-approval 各一项红测。修改后含包边界 3 文件 89 通过。真实探针对照模型为 gpt-6.3-astra，切换与恢复均经新配置确认。 | 下一步增加限长 WAV 输入、网关归属与单轮发送证据。 |
| 2026-12-16 / Codex / V1 | V1c 网关只收自由导师单轮 16 kHz 单声道 PCM16 WAV，最长 30 秒。拒绝畸形、夹带转写及跨任务提交，传输回调不持有原音，会话账本只记录原音标识、随附文字和回答。 | 红测确认原网关误收非法输入且忽略合法音频。修正后 3 文件 24 项通过，验证逐字节传递、再次检查能力、迟到结果、中断及空历史。 | 实测 Astra 支持侧并补录音设备生命周期。 |
| 2026-12-16 / Codex / V1 | V1d 通过 Gateway 与 ChatGPT 原生会话单轮实测。Linux 手动夹具用 Flite 生成随机五位英文数字的 WAV，合成临时文件在请求前删除。提示词不含答案，禁工具，未传入用户声音。 | 实测 gpt-6.3-astra 返回正确五位数，source=agent，首段文字 9845 ms，总耗时 9950 ms（不含探针和合成）。预检 tsc 报 3 个测试可选字段和断言类型问题，已收窄待复验。 | 无单轮费用回执，成本未知。继续验证首段中断。 |
| 2026-12-16 / Codex / V1 | V1e 原音会话首段中断。通过真实 Gateway、acp-client 原生会话及随机合成语音验证。 | gpt-6.3-astra 首段 9775 ms，首段即发中断，11819 ms 收到 INTERRUPTED，只有一个增量且已解除会话绑定。 | 模型响应为文字，朗读继续使用独立 TTS。下一步麦克风所有权、主动发送与先停播再中断。 |
| 2026-12-16 / Codex / V1 | V1f 自由导师发送按当前语种选定的运行时，先停播再发中断，原音随附文字不进重试，离线或忙碌时禁止原音进入文字、引导和队列通道。 | tutor-session-states 先复现中断前未停播，修复后连同 ChatComposer 两个 DOM 文件通过，校验停止顺序、运行时选择及失败后不重发文字。 | 接续按键录音、授权迟到、录音收尾与重新进入。 |
| 2026-12-16 / Codex / V1 | V1g 导师录音使用已选设备，申请权限、采集和编码分别限时，结束时先释放设备。录音须二次确认发送，换域、丢弃、页面隐藏和断连均清除暂存。 | 首次 DOM 测试复现缺少录音入口。实现后 4 项通过但 React 在页面销毁后更新导致套件报错。修正测试还原顺序并扩展手动发送、丢弃、设备断开，复跑 3 文件 4 项 41 断言通过，无未捕获错误。 | 继续用隔离 Chrome 虚拟设备实测录音编码、取消与轨道释放。 |
| 2026-12-16 / Codex / V1 | V1h 新增 scripts/ops/verify-coach-recorder.ts，独立 Chrome 配置和虚拟麦克风，只向回环校验服务发合成数据。 | 真实 Chrome MediaRecorder 录制约 1.2 秒，OfflineAudioContext 解码后生成 38444 字节非静音 WAV，通过生产解码器。正常结束与取消两条音轨均 ended。前述 tsc 预检复跑通过。 | 本机无 /dev/snd，不能据此确认实体设备、扬声器听感或 Tauri WebView。核查前端提交与网关会话路由后跑门禁。 |
| 2026-12-16 / Codex / V1 | V1i 更新运行时文档与发送提示，区分 LexDistill 台账和外部运行时留存。独立 Chrome 再测 36524 字节 WAV，正常和取消均已释放。 | 定向 18 文件 146 通过、6 跳过，tsc 和差异检查通过。首轮全量命中 test-timeout-ceiling.test.ts，native-luna-audio 显式 90000 ms 超过 60 秒。两项新增手动语音探针均已收紧至 60000 ms。 | 保留首轮全量日志，再按原顺序复跑，定向增加超时上限检查。 |
| 2026-12-16 / Codex / V1 | V1 单轮原音完成。[运行时说明](agent-runtime.md#自由导师单轮原音)记录模型能力、实测时延与复现入口。开发、验证副本 29 文件逐字节一致，随后只改台账。 | 首轮 1788 通过、17 跳过、1 失败，原因见 V1i。修复后按顺序通过定向 19 文件 147 项、6 跳过，tsc、git diff --check、全量 327 文件 1789 通过、17 跳过、0 失败（110.05 秒）、Web 构建、冻结安装 766 项无变化。未见本轮残留进程。 | V2 验连续追问、设备隐私和发音证据。保留 Web 分块提示。原音实测和 Chrome 虚拟设备另计，实体设备及安装包待验。 |
| 2026-12-16 / Codex / V2 | V2a 增加 voice-dialog 双段原生录音探针。首轮 10790 ms 正确，第二轮虽标记完成却换了线程，验收失败。复现普通否定词“不要”会增加 flashcards.draft_dismiss，引起工具集变化与会话重建。 | 工具目录红测确认多出丢弃工具。改为按分句识别丢弃操作，排除否定句。tool-catalog、turn-tools 15 项通过。未改变固定任务工具门禁或扩大授权。 | 按相同提示重测双轮线程、答案和本地台账。另已复现全静音返回综合 0 分，待修复。 |
| 2026-12-16 / Codex / V2 | V2b 真实 ChatGPT 原生 gpt-6.3-astra low 同线程连续两轮。分别发送不同合成英文五位数，第二轮需先复述上一段再给出新数字。 | 原提示复测通过 16 个断言。第一轮 8545 ms、第二轮 2547 ms，模型、线程、两个答案均正确。LexDistill 台账 2 条变 4 条，标题和文本未发现录音头部的 base64。 | 仅验证按键录音连续追问，不代表全双工语音或外部数据零留存。继续处理本地声调证据不足与重录对照。 |
| 2026-12-16 / Codex / V2 | V2c 声调跟读改为本地信号对照，撤掉把有声窗比例当流畅度的加权分。展示采样时段、目标高低和基频中位数，同一词条和设备仅比较最近两次有效测量。全静音、直流偏置、无规律噪声或缺段不输出分数。 | DOM 首测确认静音曾返回综合 0 分。改后定向 5 文件 21 项通过，含合成正反音高、噪声、取消、切词、两次跟读与 pagehide。麦克风按已选设备申请，权限、录音、分析均限时。 | 等分时间窗没有音节对齐。尚无教师标注录音，不据此评判英语音素、重音或日语长短音、促音、音高是否正确。继续核对隐私与门禁。 |
| 2026-12-16 / Codex / V2 | V2d 录音隐私和清除入口。跟读页清除音高对照同时清除上一次数据和波形，录音期间禁用参考音按钮。导航及文档说明本地对照和 TTS 的限制。 | 红测发现旧清除按钮逻辑只隐藏报告，重录仍显示上次数据。修复后定向 2 文件 4 项通过，含重录对照、清除再录、静音和换词。复核了操作后的视图刷新。 | 复跑工程门禁。已发送的导师录音不承诺由应用远程删除，清空界面不删除文字历史。 |
| 2026-12-16 / Codex / V2 | V2e 用真实 Chrome 临时配置挂载生产跟读 Hook 和报告组件，虚拟麦克风播放本地合成的 180 与 300 Hz 信号。 | 第一次临时脚本遗漏浏览器配置目录变量，在启动前失败。修正脚本后两次采集显示上次及本次 Hz 对照，清除后无结果也无历史，第三次在录音中触发 pagehide，三条音轨均 ended。 | 虚拟设备不验证真实人声质量。工具选择规则变更后重跑单轮与中断实测。 |
| 2026-12-16 / Codex / V2 | V2f 复核工具选择修复后的原生单轮和中断，完整证据边界见[连续追问与录音隐私](agent-runtime.md#连续追问与录音隐私)。V1 与 V2 共 39 个改动文件，门禁后仅追加台账。 | Astra low 单轮首段 10006 ms、完成 10159 ms、随机数字正确。另一次首段 10970 ms 触发中断，总计 13018 ms 收到 INTERRUPTED，只有一个增量且已解绑。依序通过定向 27 文件 190 项、7 跳过，bunx tsc -b --force、git diff --check、bun run test:all（327 文件 1789 通过、18 跳过、0 失败，87.16 秒）、Web 构建和冻结安装 766 项无变化。保留混合导入与大分块提示，无本轮残留进程。 | V2 待验证。仓库未找到获授权的教师标注录音与逐段判定，无法计算一致性、误报和漏报。原音为按次提交，未验证双向实时语音、实体麦克风及 Tauri 安装包。下一项 E1 可独立进行。 |
| 2026-12-16 / Codex / E1 | E1 开始。以 dc31e01 为基线，按语种档案分离 IELTS 听说读写与 N2 语言知识、阅读、听力。 | 固定副本已完成冻结安装和 PDF 准备。现有短练习仅覆盖交流与阅读，不能代表考试成绩。 | 先验档案隔离、交卷幂等、答案与反馈快照，随后接入今日页、听力和口语自评。 |
| 2026-12-16 / Codex / E1 | E1a 增加专项协议和 SQLite v006 exam_attempts，按用户、考试、题目版本和轮次保存答题回执，不改日常练习与考试档案。 | 新接口测试先收到 404。迁移目录、结构一致性和档案升级备份恢复 3 文件 9 项通过，含旧库教材保留。 | 实现本地题目、按语种档案校验、复盘及重复交卷保护。 |
| 2026-12-16 / Codex / E1 | E1b 网关新增 8 道原创微任务和 3 个专项路由。按语种目标获取题目，客观题只在服务端判定。写作、口语保存自评维度、本人文字和改进点。按题目版本和轮次事务提交，复盘读原始快照。 | exam-practice.integration 从 404 转绿。连同日常练习、档案、阅读与边界 6 文件 65 通过、1 跳过，tsc --force 通过。覆盖非法评分、跨用户与考试、跳轮、异答重交、同答重放和重启读取。 | 接入今日页，听力播放失败不计完成，口语在本机回听，不持久化原音。 |
| 2026-12-16 / Codex / E1 | E1c 今日页按当前档案显示独立专项，复用 TanStack Query 及现有组件，按题目和轮次查看历史，允许同题重练。听力须播放结束才开放选择，口语与导师共用录音生命周期，口语回听仅走本机。 | 首次 DOM 检查因入口尚不存在失败。接入后今日页、专项与导师等 5 文件 6 项 88 断言通过，覆盖伪成功回执拒绝、播放失败、同题复盘、跨语种切换。 | 继续检查口语真实录音与回放、历史隔离和失败后草稿保护，核对类型及完整门禁。 |
| 2026-12-16 / Codex / E1 | E1d 独立 Chrome 验证生产专项组件、录音器、音频播放、网关路由和内存 SQLite。使用合成设备、两条练习笔记，不请求模型。 | 完成口语录音、回听、提交、重录途中切写作及提交。2 次 POST 均无音频，数据库仅有口语和写作各一次本人自评，2 条麦克风音轨均 ended。前端与网关 tsc 预检通过。 | 不据此确认实体设备、真实 TTS 服务或考试表现。继续核对异常回执、重启恢复和交接。 |
| 2026-12-16 / Codex / E1 | E1e 回执同时核对题目完整快照、答案、考试及轮次。共享录音 Hook 按实际引擎代际识别停播，避免猜测播放器内部计数。 | 红测复现篡改题干但保留同一题号会显示错误复盘。修正后 3 文件 4 项 120 断言通过。包含提交已落库、回执受损后原样重试仅存一份，注入 SQLite 写失败零残留，拒绝夹带音频的自评。 | 增加正式备份恢复断言，补录题型来源与能力边界。 |
| 2026-12-16 / Codex / E1 | E1f 使用正式 SQLite 快照导出再次打开并核对两个考试的记录，集中管理前端缓存键。[架构说明](architecture.md#考试专项与复盘)记录原创任务范围、官方维度来源、听力与录音限制。 | 专项、快照及 DOM 4 文件 8 项通过。备份恢复后 IELTS 两轮、写作自评与 N2 四项可读，integrity_check 为 ok。 | 执行完整工程门禁并复核验证副本。 |
| 2026-12-16 / Codex / E1 | E1g 首轮门禁定向 125 通过、1 跳过、1 失败、1 未捕获错误。保留 scope-first-failure.log。 | Gateway db-backup.test.ts 文件库导出成功并携带表计数耗时 37129 ms 超过 20 秒，超时后同一断言收到 false。未见工作树热重载，宿主有较高内存压力，原因未证实。未调整超时，备份与专项恢复 3 文件 7 项连续三次全通过，该例分别 614、634、694 ms。 | 按原顺序完整复跑。记录为偶发观测项。 |
| 2026-12-16 / Codex / E1 | E1h 第二轮定向 126 通过、1 跳过，tsc 和差异检查通过。全量 1790 通过、18 跳过、1 失败。 | textbook-empty-startup.test.ts 的新库重开用例 43904 ms 超时，无数据断言失败。宿主 I/O 压力 full avg60 约 37%，保留 e1-second-all.log。测试临时库移至独立 /tmp 目录，仍使用文件数据库及原 20 秒上限，启动与备份等 4 文件 8 项连续三轮通过，重开 43–49 ms。 | 在该临时目录复跑门禁，随后在原磁盘验证真实二进制，区分环境压力和功能结果。 |
| 2026-12-16 / Codex / E1 | E1i 工程门禁按原顺序复跑通过。临时测试库在单独的 /tmp 子目录，未修改产品存储位置和测试时限。 | 定向 27 文件 127 通过、1 跳过，bunx tsc -b --force、git diff --check 通过。bun run test:all 共 329 文件 1791 通过、18 跳过、0 失败（85.63 秒）。Web 构建通过，冻结安装 766 项无变化。保留分块与混合导入提示。 | 验证 Linux 编译二进制的交卷、跨进程重启及退出。 |
| 2026-12-16 / Codex / E1 | E1j 已完成。Linux 编译 Gateway 和 PDF 资源独立复制，在原磁盘用临时 HOME 和实际 SQLite 文件、回环 HTTP 验证，无凭据、无用户学习库。 | 两个语种各交一题并重复提交。两次进程身份不同，第二次完整读回两份原回执，v006 记录共 2 条，integrity_check 为 ok。两次标准输入 shutdown 都退出 0 并释放端口。最终代码再跑 Chrome 虚拟麦克风和自评通过。 | 首版 8 道原创微任务，同题重练。听力播放为受控测试，未验证外部 TTS、实体音频、不同口音和噪声。口语写作仅自评。V2 教师标注仍待验证。下一项 S1 需单独验证真实桌面安装和升级，不能用 sidecar 代替。 |
| 2026-12-16 / Codex / S1 | S1a 从 e9e0e57 接手。用户追加自动检查、原地升级、增量下载。保持学习库与更新缓存分离。 | 现有启动、顶栏和设置页三处调用 check，安装总是 downloadAndInstall，发布流程没有差分产物。 | 实现统一检查、签名验证、可复用的安装包和发布端差分产物。 |
| 2026-12-16 / Codex / S1 | S1a-1 检查接口合并并发请求，按原生返回结构校验，移除前端直调安装插件。 | 旧实现模拟桌面三入口同时检查实际 3 次，错误结构被接受。新接口回归 2 通过，失败后可重试。升级前后桌面壳既有测试各 5 通过。 | 仅接口测试，待原生缓存、安装、界面联调及发布差分验证。 |
| 2026-12-16 / Codex / S1 | S1a-2 将基础包与目标包放入专用缓存，按版本散列命名。只接受更小且基础包匹配的 zstd 补丁，限制输入、输出和解压窗口，验证后原子写入。 | cargo test --locked --lib 共 7 通过。覆盖错误基础、补丁篡改、输出超限、目标摘要、验证失败保留旧包及清理范围。 | 还需接入 Tauri 的真实签名校验与安装、验证发布工具互通。 |
| 2026-12-16 / Codex / S1 | S1a-3 注册桌面检查、准备、立即安装及退出安装命令。锁定校验过的目标版本和本仓库发布地址，限定下载时间与大小，安装前由 Tauri 再验签，退出不等待网络。 | 隔离副本 cargo test --locked --lib 8 通过，新增来源、版本、伪造主机和查询参数校验。 | 尚未实际替换系统包。继续接前端及带版本签名的差分发布测试。 |
| 2026-12-16 / Codex / S1 | S1a-4 通过 TanStack Query 共享检查结果，Zustand 持久化自动更新开关。启用时启动与每 6 小时检查、后台准备、正常退出安装，提供立即安装与手选整包。收回前端通用安装和进程权限。 | 首次 tsc 发现测试夹具 kind 推断过宽，已收窄。8 个文件 74 项通过，含 DOM 补丁失败不偷下整包、用户切换整包、关闭自动更新及无强制重启。 | 真实公开 latest.json 0.2.1 可访问，资产为 API 数字 ID，签名未绑定版本。新发布需固定版本下载地址并验证签名。继续发布脚本和全门禁。 |
| 2026-12-16 / Codex / S1 | S1a-5 发布先生成草稿，收齐 Linux deb/rpm、Windows NSIS/MSI 和 macOS arm64 后检查带版本签名，按同安装器上版构建差分并还原比对，保留旧客户端别名和完整安装包。 | 公开 Linux 0.1.2 到 0.2.1 文件在隔离目录用临时密钥重新签名测试。minisign 验签和 zstd 还原成功，100437386 / 104161800 字节，少下载 3.58%。 | 未动生产签名或发布。继续实际 Rust 客户端互通、工作流校验和工程门禁。 |
| 2026-12-16 / Codex / S1 | S1a-6 新增 Tauri mock runtime 离线签名夹具，验证同版缓存免下载和拒绝改包、跨版重放，Windows 安装前保留 Tauri 原有退出清理。 | Rust 隔离副本 10 通过，其中仓内 9 项，另 1 项为临时真实 deb 互通试验。Rust 读取脚本生成的清单，判定 delta，实际还原、验签并重新读取为 cached。 | 使用一次性测试密钥，未安装旧公开包。待发布保护、完整门禁和交付验证。 |
| 2026-12-16 / Codex / S1 | S1a-7 加入公开版本保护并更新使用说明，仓内 Windows 与桌面 capability schema 保持同步。 | YAML 可解析，发布脚本单独 tsc 通过，Rust 格式复核和锁定依赖测试 9 通过。按顺序相关 74 通过、tsc -b --force、diff --check、全量 1794 通过 18 跳过 0 失败、web build 和 frozen 通过，保留大 chunk 提示。 | 准备隔离 Linux 产物实测。GitHub 托管工作流、用户系统安装与多平台升级尚未执行。 |
| 2026-12-16 / Codex / S1 | S1a-8 隔离模拟发布草稿，临时 GH 命令仅处理本地文件。测试使用真实 Tauri 签名、minisign 和 zstd。 | 五类安装器、8 个平台键，4 个差分更小并通过还原，随机无收益的 RPM 只保留整包。二次篡改测试包后流程失败且未触发公开步骤。 | 模拟未使用实际 GitHub 令牌、托管 runner 或正式发布。继续本地 Tauri deb 打包验证。 |
| 2026-12-16 / Codex / S1 | S1a-9 用配置公钥验证公开 0.2.1 deb，检查无维护脚本后在独立 dpkg 根目录安装，依赖状态取自本机两个运行库。 | 补齐普通账户的 sbin 路径后安装和 md5sums 通过。旧版实际 Gateway 启动退出 1，引用 CI 机器 jsdom 的 xhr-sync-worker.js 绝对路径，尚未创建学习库。 | 不能声称旧包成功建库。改用对应历史源码产生旧库，验证新包可独立启动，核查发布时的 Bun 版本。 |
| 2026-12-16 / Codex / S1 | S1b-1 用 v0.2.1 标签 4cdc4de 的源码实际写入日语档案与 v48 SQLite，并保留快照。修正构建脚本，jsdom XHR worker 作为同级入口打入独立二进制。 | 当前产物隔离构建机文件时复现退出 1，单加入口仍失败。设置入口命名后移开开发机 worker，独立 Gateway 两次启动通过，两种题目记录和完整性正确，退出 0，端口释放。 | 首次 deb 已构建签名但含原缺陷，禁止交付。继续保留 v48 学习记录并重打包。 |
| 2026-12-16 / Codex / S1 | S1b-2 以公开 v48 迁移历史为准，升级前检查点和校验快照，写锁内原位保留旧账、旧表并运行嵌套迁移事务。未识别的历史停止打开，不再重命名数据库或删除 WAL。 | 三项旧实现回归先失败，修复后存储相关 15 项通过。真实 v0.2.1 源码产生的旧库副本升级为 v006，原记录 48 项、日语与日常会话设置仍在，integrity_check 为 ok。 | 仅 v0.2.1 已知历史与现行基线，其他旧分支不可自动重置。待重打包验证、恢复测试与门禁。 |
| 2026-12-16 / Codex / S1 | S1b-3 发布环境固定 Bun 1.4.4，加入 Linux 编译后隐藏构建依赖、独立 HOME 启动、检查健康与退出的强制验收步骤。 | 两份发布脚本单独 tsc 通过。隔离副本移开整个根 node_modules 后，编译产物通过本地健康检查并经 stdin 退出 0。 | 开始重新构建测试 deb 和完整门禁。 |
| 2026-12-16 / Codex / S1 | S1b-4 使用临时版本覆盖 0.2.2、临时密钥、release opt-level 1 重建 Linux deb，仓库正式版本未变。用公开 0.2.1 作基础，从补丁还原并在同一隔离 dpkg 根目录升级。 | CLI 实签版本 0.2.2，差分 95535104 / 123120222 字节，节省 22.41%。Rust 9 项和临时互通 1 项通过，验签并 cmp 还原包，dpkg 记录 0.2.1 → 0.2.2，安装后 md5sums 与 Gateway 二进制对比通过。 | 仅 Linux 隔离安装，宿主提供 GTK/WebKit，未走系统授权弹窗或实际 GUI 退出流程。继续已安装 Gateway 的旧库启动和恢复。 |
| 2026-12-16 / Codex / S1 | S1b-5 已安装 Gateway 在隔离 HOME 打开 v48，重启并使用自动备份拷贝恢复。 | 首次探针把 GET 的嵌套 profile 当作顶层字段，核实 API 后改正。三次均读回用户、日语、日常会话、每日目标，保留 48 条历史记录，v006 与备份完整性通过，退出 0 并释放端口。 | 发现备份验证的临时 SQLite 文件留下 .tmp-shm 和 .tmp-wal，下一步补清理和回归。 |
| 2026-12-16 / Codex / S1 | S1b-6 校验私有快照时统计表数，关闭只读连接后清除该临时副本的 WAL 和 SHM。源库和目的库的文件不清除。 | 将临时文件断言从后缀 .tmp 扩至包含 .tmp 后复现 3 项失败，修复后 15 项通过。前轮 91 项相关、1796 通过、18 跳过，构建与 frozen 均通过。 | 针对清理修改重新打包并复核。 |
| 2026-12-16 / Codex / S1 | S1b-7 最终产物在另一空白根目录复验。公开 0.2.1 deb 验签安装，基于该完整文件的真实补丁经 Rust 客户端重建和再次验签，交给隔离 dpkg 升级到临时 0.2.2。 | 最终差分 95568032 / 123120672 字节，较完整包少 22.38%。安装文件校验通过。实际安装的 Gateway 迁移、重启和恢复均保留日语档案、会话目标和每日目标，完整性通过，备份仍为 v48，临时文件零残留，三次退出 0 且端口释放。 | 该比例依赖具体包，试验显式提供了基础文件。旧客户端第一次过渡仍需完整包。未执行生产发布、GUI 和 Windows/macOS 真实安装。 |
| 2026-12-16 / Codex / S1 | S1b-8 最终工程门禁，范围包括检查、下载和安装、发布草稿、独立启动与 v48 迁移。 | 相关 13 文件 91 通过，tsc -b --force、git diff --check、test:all 331 文件 1796 通过 18 跳过 0 失败、Web 构建和 frozen 均通过。Rust 9 项及额外隔离互通 1 项通过。Web 仍有大 chunk 提示。 | S1 继续进行。下步在干净桌面验证关闭窗口触发真实安装、系统权限交互和跨平台重启，核验正式 GitHub 草稿与签名后方可交付。本次未对外发布。 |
| 2026-12-16 / Codex / S1 | S1c-1 将本机 master 的 1b7fba1 与 fe7ff0a 在 rc/desktop-beta 整合，解决 6 处冲突。保留 v48 无损升级、最小桌面权限和独立 jsdom worker。CI 供发布流程复用，检查时移开开发依赖。 | 存储相关 11 通过、Rust 10 通过。独立 Gateway 启动并读取 25 个工具，退出 0。CI 脚本 tsc 和前端厂商依赖扫描通过。 | 候选分支推送后检查 GitHub Actions。未打标签，未更改默认分支。 |
| 2026-12-16 / Codex / S1 | S1c-2 已推送候选提交 cded1e1，首次 GitHub Actions CI #49748634476 失败。 | Typecheck 和前端扫描通过，1793 通过、18 跳过，news-reliability.test.ts 三项失败。首个为全文摘录断言，另两项是候选源 HTTP 错误分类和首源成功。后续构建与 Rust 被跳过。 | 测试注入了 fetcher 但 example 子域仍走真实 DNS。隔离测试解析，复跑并保留原校验。 |
| 2026-12-16 / Codex / S1 | S1c-3 仅在 news-reliability.test.ts 中逐例替换 DNS 查询并还原，保留 URL 校验和 HTTP 断言，确认全文流程实际检查了文章主机。 | 原环境 9 通过，模拟 example 子域 NXDOMAIN 精确复现同名 3 失败；修复后 9 全过。URL 校验、导入、新闻相关共 38 通过，3 项联网用例按配置跳过，完整 tsc 与差异检查通过。 | 推送后复验 Linux CI，继续 UI1。 |
| 2026-12-16 / Codex / S1 | UI1a 首次设置改用本次校验成功的真实档案，覆盖四个水平，保存响应核对语言与水平，失败保留草稿，主操作统一进入今日学习。 | 受控 DOM 先复现离线误弹，再验证高级档案、服务返回错误水平、重试与导航。引导 6 项通过。 | 暂未验证桌面冷启动。接着整理设置和今日学习。 |
| 2026-12-16 / Codex / S1 | S1c-4 复验 1a39c3e，GitHub Actions [CI #49765179465](https://github.com/yitom486/lexdistill/actions/runs/49765179465) 成功。 | Ubuntu 22.04 类型、前端依赖检查、工作区 1796 通过 18 跳过 0 失败、Web 和 Gateway 构建、独立 sidecar 冒烟、Rust 10 通过。 | 尚未覆盖本次 UI 改动，提交 UI 后再跑。未触发发布或安装包升级。 |
| 2026-12-16 / Codex / S1 | UI1b 设置分为学习档案、语音与录音、词典与 Anki、AI 模型、应用与数据。引导与档案共用选项，连接状态注明学习服务。 | 设置组受控 DOM 8 例通过，验证默认页无多余查询，桌面模拟环境可见检查更新和备份，浏览器隐藏，未检查不显示已是最新。 | 未运行安装器。下一步调整今日学习的主操作。 |
| 2026-12-16 / Codex / S1 | UI1c 今日学习将首个未完成任务与真实进度放到首屏，拆出 PlanStep，收起重复课程入口，保留热身、其他任务、路线与短练习。 | 引导、设置、计划 5 个测试文件共 9 个顶层用例通过，含主操作跳转、缓存过期、真实零值及活动记录。 | 待隔离界面复核及全量门禁，再更新设计说明和 CI。 |
| 2026-12-16 / Codex / S1 | UI1d 首次引导切语种也读取对应档案，复用设置页的 TanStack 查询，拒绝账户或语言不符的响应，避免把原水平写到另一语种。 | 先复现错误响应后仍切换的问题。补测读取失败、韩语档案回填、保存期间 Esc 与跳过、完成后再练、路线去重。受控交互 9 项通过，独立库 Chrome 核对三页布局。 | 未执行原生桌面安装、真实升级或真实用户写入，继续全仓复验。 |
| 2026-12-16 / Codex / S1 | UI1e [桌面交互设计](desktop-interaction-design.md)记录实际问题、已落地路径和 UI2、UI3 验收建议。 | Chrome 1366×850 复核引导与今日学习，1040×720 复核设置。语种档案回归并入后 6 文件 10 顶层用例通过，tsc 和差异检查通过。 | 导航重组尚属方案，未改页面标识及持久化设置。下一步核对全仓门禁。 |
| 2026-12-16 / Codex / S1 | UI1f 候选分支本地门禁通过。 | bun test 相关 10 通过，bunx tsc -b --force、git diff --check、bun run test:all 332 文件 1797 通过 18 跳过 0 失败，build:web、frozen 和 scan:vendor 通过。隔离预览退出，未触碰用户主工作区。 | Web 构建仍有大于 500 kB 的分块警告。下一步推送并查看 GitHub Actions，保留 S1 的原生安装与升级验证。 |
| 2026-12-16 / Codex / S1 | S1d-1 移除桌面地址协商失败后继续访问 Web 开发端口的路径。按 Rust 分配范围校验端口，健康检查通过后再配置 HTTP、WS 并挂载 App。 | 旧版受控测试预期拒绝 8080，实际成功返回。修复后启动及平台 11 项通过，异常服务不挂载，延迟监听后可以手动重连。 | 补验取消、超时、迟到 IPC 和编译 Gateway，认证或签名不由健康检查证明。 |
| 2026-12-16 / Codex / S1 | S1d-2 启动请求加入单次时限和卸载清理，迟到结果无法发起请求或覆盖连接信息。 | 相关 8 文件 21 项通过，包含延迟 IPC、超时与取消。Chrome 注入受控 Tauri IPC 响应，失败时只显示重连页面，成功时通过实际编译的 Gateway 读取隔离档案和今日任务，WS 连接与断开均有日志，预览退出 0。 | 前端握手不等于实机 WebView 安装验收。等待 test:all 与远程 CI。 |
| 2026-12-16 / Codex / S1 | S1d-3 桌面启动与 UI 整合的本地门禁完成。 | bun test 相关 21 通过，bunx tsc -b --force、git diff --check 均通过，bun run test:all 333 文件 1798 通过 18 跳过 0 失败。build:web、frozen、scan:vendor 通过。 | 保留既有 Web 分块警告。待本轮 UI 的 CI 完成，再推送启动保护以免取消运行中的检查。 |
| 2026-12-16 / Codex / S1 | UI1 交互首批完成，6a86c9f 的 [CI #49767190026](https://github.com/yitom486/lexdistill/actions/runs/49767190026) 通过。 | 远程 1797 通过 18 跳过 0 失败，Web 与 Gateway 构建、独立 sidecar 冒烟和 Rust 10 项通过。 | S1d 启动保护单独提交复验。UI2 建议从阅读中随问和返回原位开始。S1 原生安装验证仍未完成。 |
| 2026-12-16 / Codex / S1 | S1d 已完成。a288f30 的 [CI #49768251654](https://github.com/yitom486/lexdistill/actions/runs/49768251654) 通过，远端 master 保持 a2211693。 | Ubuntu 22.04 类型与依赖扫描通过。工作区 333 文件 1798 通过 18 跳过 0 失败，Web 构建、Gateway 构建与移开 node_modules 后的启动检查通过，Rust 10 通过。隔离测试和预览进程已退出，端口已释放。 | 仅回写台账。未发布或触发发布工作流，S1 继续验证真实系统的安装、退出更新和重启。UI2、UI3 待开展，V2 教师标注对照仍待验证。 |
| 2026-12-16 / Codex / UI2 | UI2a 将现有页面重组到今天、学习、复习、学情。按容器切换阅读布局，保留同一份材料和答题节点。更新共享主题、焦点和按钮 token。 | 先复现四组与预期不符、每篇文章渲染两次。修复后 workspace-layout、no-hardcoded-colors 共 4 项通过，三语可用页逐一核对。 | 继续改侧栏、顶栏和助教停靠。须复测键盘、不同窗口宽度与已有可达路径。 |
| 2026-12-16 / Codex / UI2 | UI2b 重构侧栏。品牌和折叠放到顶端，档案与设置固定在底部，主要分组可展开，折叠偏好通过 Zustand 保存。 | 侧栏、入口、窄窗焦点、计数和阅读布局 4 文件 7 项通过。 | 下一步整合顶栏、首页与助教。 |
| 2026-12-16 / Codex / UI2 | UI2c 顶栏集中搜索、语言与助教。今日学习使用主题插画、主任务与双栏短练习，设置明暗双主题。 | 初次短练习测试发现进度分隔文案不兼容，恢复后首页、主题和导师 7 文件 9 项通过。1366×850 截图复核并修正插画裁切。 | 完成阅读引用、助教停靠以及小窗深色验收。 |
| 2026-12-16 / Codex / UI2 | UI2d 阅读区和助教在宽屏并排，窄屏保留浮层。划词工具支持问助教，先预览并显式追加，未插入的引用不持久化。 | 新增 reading-quote.dom 测试初跑缺少引用组件，完成后 10 断言通过，覆盖真实 Range 选择、保留已有草稿、关闭后焦点返回、答案节点不变、不自动发请求。独立 Gateway 1200×800 验证阅读正文不再被默认面板遮挡。 | 继续复核语种切换、主题与小窗。未对真实模型发送选区。 |
| 2026-12-16 / Codex / UI2 | UI2e 设置页拆分档案入口和四项指标，区分题库读取失败、加载和真实空态，统一闪卡、错题、写作、学情页标题及标签，调整短窗口导航。 | 修正测试在读取失败时过早点击及语种切换后销毁 DOM 的时序。16 文件 24 项通过，含英转韩清除引用。独立 Chromium 和隔离 Gateway 检查 850×720 设置、1160×770 题库、1200×800 阅读与 1366×850 首页。 | 浏览器使用模拟窗口桥，未验证安装态。题目导师旧快照缺少归属，下一步约束启动恢复与语种切换。 |
| 2026-12-16 / Codex / UI2 | UI2f 题目讲解快照保存学员和语种。恢复等待档案就绪，旧快照或归属不符保留内容并关闭自动打开。切换时同步阻止旧题渲染，卸载沿用原有流清理。 | tutor-scope.dom 和 reading-quote.dom 均通过，验证恢复时机、换语种、不同用户和旧快照、选区引用。 | 受控 DOM 未调用真实模型。下一步全量门禁及 CI。 |
| 2026-12-16 / Codex / UI2 | UI2g 两个助教面板共享宽度计算、指针捕获和键盘处理。窗口缩小时保留原偏好，方向键从实际可见宽度开始调整。 | 新增用例先在旧接口失败，修改后通过。模拟 1200px 窗口和 920px 偏好，两个面板均从可见的 504px 缩到 480px。复核深色首页及并排阅读截图。 | 首轮全仓执行中遇到新用例与旧接口并存，不能作为最终验证。固定代码后重跑。 |
| 2026-12-16 / Codex / UI2 | UI2h 交互设计与验收边界已同步。临时 Gateway 和 Vite 均退出，两个端口无监听。 | 首轮全仓 1801 通过、18 跳过、1 失败，tutor-scope.dom 在新用例与旧接口并存时读不到 coach.handle。完成实现后按序通过定向 17 文件 25 项、强制类型检查、差异检查、全仓 336 文件 1802 通过、18 跳过、0 失败、Web 构建、冻结安装 762 项无变化及厂商扫描。 | 保留分块超过 500 kB 警告。待 GitHub Actions，安装态与真实模型联动未验证。 |
| 2026-12-16 / Codex / UI2 | UI2i 候选代码 `13125c0` 已推送，远端 master 仍为 `a2211693`。 | [Linux CI](https://github.com/yitom486/lexdistill/actions/runs/49774794460) 全部步骤成功。全仓 336 文件 1802 通过、18 跳过、0 失败，Web 和 Gateway 构建通过，独立 sidecar 冒烟通过，Tauri Rust 10 项通过。 | 未发布。安装态真实中断与返回仍待验收。UI3 走查发现写作有两个生成入口、固定日文提示和切题清空答案，下一步处理。 |
| 2026-12-16 / Codex / UI3 | UI3a 合并工作室与做题页的写作题干生成逻辑。统一选择器、输入框和按钮，按当前学员和语种出题。拒绝空题组、重复题号和无效题干，只有收到 collectionId 才提示已写入队列。 | 新增用例先复现两个生成入口、空返回未报错。恢复原有工作室标题后，practice-generation-states 与 pronunciation-import-states 两组 DOM 均通过。 | 下一步恢复分题草稿，核对批改回执、重试与错题写入。 |
| 2026-12-16 / Codex / UI3 | UI3b 新增 SQLite v7 写作批改回执。学员、请求编号和输入指纹共同限定重放。先存模型结果，错题与完成标记在同一事务提交，沿用原题语种。 | 受控 HTTP 重放旧实现调用模型 3 次，修复后 1 次。并发、跨语言冲突、错题写入故障和事务恢复通过。更新旧库模拟与迁移目录后，含既有档案升级共 6 文件 38 项通过。 | 中断在模型结果落盘之前时无法推断成功，拒绝自动重批。下一步客户端保存请求编号，区分草稿、未确认与批改结果。 |
| 2026-12-16 / Codex / UI3 | UI3c 写作按学员、语种、入口保存当前题组和每题回答。已写入的本机草稿支持返回恢复，换题组先确认。提交绑定稳定请求号，核对请求、题号及答案后才显示评分与错题状态。 | 原测试复现切回首题输入为空。修复后两组 DOM 通过，覆盖切题迟到结果、失败后重新打开、错配回执、同编号重试、不同学员与语种、修改答案清除旧分数。 | 本机存储失败将显示警告。待联调和强制类型检查。下一步阅读与跟读。 |
| 2026-12-16 / Codex / UI3 | UI3d 阅读作答从材料和划词逻辑中拆分。保存语种、来源与篇目对应的选择和轮次。上一步回显选项，未确认时锁定原答案，重开后由用户核对同一轮。 | 新增回归先复现上一题选项消失。修复后阅读引用、练习状态与 R11 验收三组 DOM 通过，核对重新打开不自动请求、失败重试请求体相同。 | 待全仓验证 Gateway 重放与计分。接续跟读设备、权限和录音回收。 |
| 2026-12-16 / Codex / UI3 | UI3e 声调练习改为按工作区宽度排布，录音前标明麦克风、用途和本地释放方式。设置、跟读、口语自评与助教复用设备枚举。权限失败在原位提示，未识别指定设备不改用其他麦克风。 | 原页面缺少设备提示，新增断言先失败。改后语音、发音、听力与模拟练习等 8 文件 23 项通过，覆盖迟到授权、取消、换词和设备释放。 | 模拟录音与设备测试，未采集真实声音。下一步浏览器走查和全仓门禁。 |
| 2026-12-16 / Codex / UI3 | UI3f 首轮全仓 1801 通过、18 跳过、1 失败，G5 拦截跨模块导入。改由仓储装配注入错题写入函数，保留门禁。浏览器实测后修正阅读长选项换行与两道英文模板方向，已有库仅修正匹配旧内置内容的模板。 | 方向用例先复现英译中标签，修复后模板、G5 与批改 3 文件 11 项通过，含用户改写保留。独立 Gateway 与 Chrome 复查 1370×875 阅读、1280×810 写作和 880×740 深色写作。 | 浏览器模拟了 Tauri 窗口桥，生成实际本地题组，未发给真实模型。准备重跑全仓门禁。 |
| 2026-12-16 / Codex / UI3 | UI3g 已更新交互设计与架构说明。候选代码通过本地门禁，独立预览服务已退出。 | 按序通过定向 21 文件 83 项、bunx tsc -b --force、git diff --check、bun run test:all（337 文件 1803 通过、18 跳过、0 失败）、Web 构建、冻结安装 762 项无变化和厂商扫描。 | 保留 Web 分块超过 500 kB 警告。待 Linux CI。后续安装态测真实模型断连与设备撤权，不将受控测试视为实机验收。 |
| 2026-12-16 / Codex / UI3 | UI3h 候选代码 `0f937ae` 在独立 Gateway、临时文件库和已登录 ChatGPT 上以 codex-native 调用 gpt-6-luna low。只使用一份合成英语过去时答案。 | 原生 HTTP 200，19934 ms，返回 70 分并记录错题。关闭 Gateway 和数据库后重建两者，禁用模型调用，重放得到逐字段相同的 200 回执、错题共 1 条，重放模型调用数 0。另造中断待定记录返回 E_WRITING_UNCONFIRMED，同编号改答案返回 E_WRITING_CONFLICT。 | 仅验证这一份答案的端到端链路与持久化，未验证评分准确率。待 GitHub Actions、安装后 WebView 和真实音频设备验收。 |
| 2026-12-16 / Codex / UI3 | UI3i 代码 `0f937ae` 已通过 [Linux CI](https://github.com/yitom486/lexdistill/actions/runs/49793559199)。实测结束后隔离端口已释放，临时库、浏览器配置和探针已清理。 | 远端工作区 337 文件 1803 通过、18 跳过、0 失败。类型检查、厂商扫描、Web 构建、Gateway 编译与独立启动检查均通过，Tauri Rust 10 项通过。 | 此后仅回写台账。UI2、UI3 仍需在安装态实测，S1 继续验证三平台升级及资产恢复。未合并 master，未发布。 |
| 2026-12-16 / Codex / UI3 | UI3j 将主工作区已有的四份使用指南同步到 `docs/user-guide/`，在 README 补入口，忽略 `.tele_bot_uploads/`。保留候选分支的架构说明。 | 四份指南与原件逐字节一致，9 个本地链接均有目标，`git check-ignore` 命中会话附件，`git diff --check` 通过。仅文档与忽略规则变动，未做安装态验收。 | 后续继续在安装态验证 UI2、UI3，并检查 S1 升级及学习资产恢复。 |
| YYYY-MM-DD / 负责人 / 任务 ID | 修改路径或提交 | 命令、结果、未验证范围或阻塞原因 | 下一个具体动作 |

### I0 验收

主线与交接分支共享祖先 6ed996b4。合并时 62 个文件有重叠，35 个文件产生冲突。保留主线 SQLite 基线、OpenTelemetry、Antigravity、pi-codemode、ACP 客户端及锁文件。合并后的验证范围如下。

- 已保留并补齐。练习统一使用 HTTP，旧 client.quiz.* 事件退出。初次读取题库和显式出题共享[生成命令](../apps/gateway/src/modules/practice/application/generate-practice-quiz.ts)。[回归测试](../apps/gateway/src/__tests__/quiz-generation-entrypoints.test.ts) 检查 GET 和 POST 两种路径的题目归属、难度、单次写入和失败响应。主观题沿用主线的 HTTP 批改。
- 已由主线替代。旧课程快查路由和 quiz.gradeSubjective 随主线退役，生产会话直接走 ACP。教材同步与后台入口共用[输入解析](../apps/gateway/src/modules/library/http/textbook-pipeline-input.ts)，由宿主传入 MCP 注册表和遥测存储。保留旧新闻记录可读性及失败时不制造新模板题的约束。
- 验收通过。11 个文件 122 项定向测试通过，覆盖出题、旧协议拒绝、工具目录、回合摘要、MCP 章节事务与包边界。`bun run typecheck` 和 `git diff --cached --check` 通过。`bun run test:all` 共 315 个文件，1,712 项通过、7 项跳过、0 项失败。与 C3 分支的测试数差异包含主线对历史迁移和旧教材流程的清理。
- `bun --filter @lexdistill/web build` 和 `bun install --frozen-lockfile --ignore-scripts` 通过。Web 仍有大分块警告。3 个实时新闻和 4 个桌面窗口测试跳过，未验证真实模型、安装包和存量学习库的升级。A1 中断回执问题尚未修改。

### C2 验收 · 2026-12-15

- 已移除仅由测试消费的 `turn-tools.ts` 转发模块与永远无法命中的 `short_explain_intent` 分支。测试直接核对工具名称和顺序，覆盖未知任务、对象原型同名键、意图和混合请求。保留本地课程快查与真实 ACP 路由。
- 局部复测命令为 `bun test --timeout 20000 agent-router.test.ts tool-catalog.test.ts session-tools.test.ts turn-tools.test.ts encounters-tool.test.ts turn-fixed-task-runtime.test.ts module-boundaries.test.ts`。共 36 项通过。测试文件 `turn-tools.test.ts` 保留历史行为用例，已直接引用工具目录。
- `bun run typecheck`、`git diff --check`、`bun --filter @lexdistill/web build`、`bun install --frozen-lockfile --ignore-scripts` 均通过。Web 仍报告大分块警告。全仓 `bun run test:all` 共 339 个文件，1,916 项通过、7 项跳过、0 项失败。跳过 3 项实时新闻和 4 项桌面窗口测试。
- 未接入新 SDK、Pi 或外部遥测。未以真实账户调用模型，未做 Tauri 安装包或原音实测。A1 的受控测试建议从 `bun test --timeout 20000 agent-streaming.test.ts session-tool-bridge.test.ts` 开始，在该范围补拒绝、超时和迟到结果。

## 1. 桌面版要完成的事

打开应用就能开始练习。导师按用户目标主动组织活动，也能在任何学习步骤中接受提问。默认由 AI 选材和安排顺序，教材可以作为参考，也可以切换到按书逐课学习。相同的学习记录支持两种路径。用户可调整、跳过或暂停安排。

首要目标是日常交流，同时重点支持英语 IELTS、日语 JLPT N2。英语与日语分别保存目标和证据。同一语言可以同时有交流目标和考试目标。保留已有语种和考试记录。本轮只交付 Tauri 桌面端。

### 建议用这三段体验验收

| 场景 | 打开应用 | 学习中 | 下次打开 |
| --- | --- | --- | --- |
| 日语日常交流兼 N2 | 看到带日期、来源和训练理由的新闻，另有到期复习和可直接作答的题 | 听读一段，做一道推断题，追问原文依据，再扮演同事复述新闻 | 能查看原文出处、自己答错的选项和反馈。系统用新语境复测同一个薄弱点 |
| 英语交流兼 IELTS | 根据可用时间选择生活情景或专项训练，能看到目标与练习依据 | 用户口述回答，导师追问，区分表达建议、发音证据与考试练习反馈 | 记住用户确认的改进点。口语练习次数、专项练习结果和目标分分别呈现 |
| 按教材学习 | 从上次阅读位置继续，或指定章节 | 所有讲解和练习可回到具体课文，临时提问后能回到原题 | 切回 AI 安排时保留章节进度、词汇、答题和复习记录 |

验收时同时覆盖无教材、无历史、AI 不可用、新闻源不可用、用户取消和应用重启。没有历史时做短诊断或让用户选择起点。已有内容在模型不可用时仍可练，明确说明哪些步骤需联网或配置模型。打开应用不应静默启动昂贵的生成任务。

## 2. 当前能力与缺口

以下按产品职责归组。目录或测试存在只代表有实现依据，实际安装体验仍需验证。

| 模块 | 现有实现与证据 | 下一项必须证明的能力 |
| --- | --- | --- |
| 目标与学习档案 | [协议](../packages/protocol/src/schemas/profile.ts)、[选项](../apps/web/src/config/learner-profile-options.ts)、[持久化](../apps/gateway/src/modules/learning-progress/persistence/profile.ts) 按语种保存交流、考试和当前水平，支持交流兼 IELTS 或 JLPT N2，目标分和日期可不填 | 验证实际安装后的多语种切换、旧库升级与备份恢复 |
| 每日学习与主动带练 | [每日计划](../packages/learner-core/src/daily-plan.ts)、[计划进度](../apps/gateway/src/modules/learning-progress/persistence/activity-plan.ts) 已有模板、进度覆盖和练习计划插入。今日页增加可离线作答的[短练习](../apps/web/src/components/today-plan/DailyWarmupCard.tsx)，支持选时长、替换、暂停和继续 | 短练习以外的教材和新闻活动仍需验证真实来源、纠错与复测 |
| 导师、随问与工具 | [上下文](../packages/agent-runtime/src/contracts/context.ts)、[工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts)、[历史](../apps/gateway/src/runtime/acp-history/acp-conversation-ledger.ts) 支持当前题目、课文、历史与工具分配。当前暂停向上游模型注入学习者画像 | 随问准确指向当前对象，返回时保留答案和位置。标注本地资料与模型输出，区分准备执行、已完成和失败 |
| 教材和个人资料 | [资料库](../apps/gateway/src/modules/library) 已有导入、目录、章级提炼、阅读和批注。PDF 同步与后台入口本轮共用输入解析 | 不导入教材也能开始。指定教材时保证出处、章节范围和断点。重试只补失败内容，保留已学资产 |
| 课程、新闻与阅读 | [新闻管线](../apps/gateway/src/modules/curriculum/application/generate-news-passage.ts) 保留真实 RSS 摘要与正文摘录。所有候选源失败时返回业务错误，不再生成离线新闻 | 区分原文、摘要、改写与模拟材料。提问能定位原句，无法取得真实新闻时不得冒充当日新闻 |
| 词典、词汇与卡片制作 | [dictionary](../apps/gateway/src/modules/dictionary)、[vocabulary-learning](../apps/gateway/src/modules/vocabulary-learning)、[flashcards](../apps/gateway/src/modules/flashcards) 已有检索、相遇记录、收藏、草稿和卡片 | 多次在不同语境遇到同一词时保留出处，避免重复建卡。导师提议和用户确认的记录可区分 |
| 复习与长期记忆 | [排程提交](../apps/gateway/src/modules/review/persistence/review-outcome.ts) 同事务更新卡片、排程事件和每日计数 | 同次提交丢失响应后再次提交只能计一次。目前事件标识依赖评估时间，需验证跨时间重试 |
| 出题与情景设计 | [出题任务](../apps/gateway/src/modules/question-generation)、[题库契约](../packages/protocol/src/schemas/question-generation.ts)、[内容工具](../apps/gateway/src/modules/learning-content) 已有选择、填空、排序、简答、翻译、写作及听力材料 | 给每项活动明确目标、难度、素材、完成条件。情景对话按沟通任务判断，不能仅按轮数判断 |
| 作答与批改 | [客观题](../apps/gateway/src/modules/practice/persistence/objective-answer.ts)、[教材批改](../apps/gateway/src/modules/practice/application/textbook-grading.ts)、[试卷批改](../apps/gateway/src/modules/practice/persistence/bank-grade.ts) 有不同快照和结算规则 | 普通题、教材题、试卷均由各自权威入口确认结果。失败保留答案，未评分不得计零分，迟到回执不得重复入账 |
| 学情、错题与反馈 | [技能记录](../apps/gateway/src/modules/practice/domain/record-practice-attempt.ts)、[学习分析](../apps/gateway/src/modules/learning-progress/application/learning-analysis.ts) 已有技能、错题、分析快照和建议 | 明确每类练习会更新哪些指标。导师的印象、聊天记录、正式作答分开。新安排能引用上次真实练习的证据 |
| 听说与发音 | [TTS](../apps/gateway/src/transport/http/tts-routes.ts)、[音高训练](../apps/web/src/components/pitch-coach/usePitchRecorder.ts) 已有朗读、录音和轮廓比较 | 依次验证原生音频、对话打断、发音反馈。转写准确率、音高匹配、专业发音评测分开验收 |
| 桌面、任务与存储 | [Tauri](../apps/desktop/src-tauri/src/lib.rs)、[教材任务](../apps/gateway/src/modules/library/application/pipeline-job-runner.ts)、[出题管理](../apps/gateway/src/modules/question-generation/run-manager.ts)、[SQLite](../packages/storage-sqlite/src) 已有进程管理、后台任务、迁移与备份基础 | 区分在内存中运行的任务和已持久化的成果。安装、升级、取消、退出、重启、备份恢复均可验证 |

## 3. 第一批清理与保留边界

本轮完成以下整理。

- 退役 `client.quiz.submit` 和未使用的客户端、协议、转发代码。现用普通客观题通过 HTTP 提交，后端依据题目判分。旧 WebSocket 请求返回 `E_UNSUPPORTED_EVENT`。题库仍校验正式提交来源。出题、主观题评估和教材练习入口保留。
- 两个教材流水线入口共用一份请求校验、来源读取和配置装配。同步仍返回结果，后台仍返回 202 和任务标识。
- 学习目标、语言和水平类型从现有协议派生。原有枚举值、学习数据和数据库结构保持不变。

### C3 清理明细

[网关装配入口](../apps/gateway/src/transport/tools/register-tools.ts) 在交接分支 C3 从 37 个减至 26 个，I0 合并后为 25 个。按 [会话工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts) 与专用入口复核，常驻注册不意味着每轮开放全部工具。临时按任务注册的批改、组卷工具和独立教材 MCP 不计入常驻数量。

| 场景 | 保留的常驻工具 | 消费方式 |
| --- | --- | --- |
| 学习与课程（6） | learning.content、learning.assess、learning.progress、learning.plan、learning.curriculum、learning.library | 会话基线，出题、批改、学情、计划、课程和资料查询 |
| 词典和界面（3） | dictionary.lookup、ui.navigate、ui.present | 会话基线，查词、导航与展示 |
| 错题和遇词（3） | mistakes.list、mistakes.resolve、learning.encounters | 按意图读取，标为掌握需明确请求 |
| 词汇讲解（2） | vocabulary.learning.context、vocabulary.learning.submit | 固定任务与 dictionary.lookup 配合，普通回合显式请求后才提供提交工具 |
| 卡片（5） | flashcards.due、flashcards.render、flashcards.collect、flashcards.anki_push、flashcards.apkg_analyze | 到期复习、卡面渲染、收藏、推送与导入检查 |
| 草稿（4） | flashcards.draft_propose、flashcards.drafts_list、flashcards.draft_accept、flashcards.draft_dismiss | 按整理、列出、接受和丢弃意图选择 |
| 专用入口（2） | learning.submit_grade、library.propose_toc | 主观题 HTTP 批改、教材与题库批改、PDF 目录草案，不默认交给通用会话 |

**已退役的 11 个全局注册**

- 移除 quiz.generateAdaptive。I0 将初始题库 GET 与显式出题 POST 收拢到同一[出题命令](../apps/gateway/src/modules/practice/application/generate-practice-quiz.ts)，按语种和讲义进度调用 learning.content。缺工具、未解锁、存储失败均返回错误。[内容收集](../apps/gateway/src/modules/learning-content/application/actions/shared.ts) 统一保存学习者、语种和难度，传输层不再二次更新题库。
- 移除 learning.practice、library.import_document、library.save_knowledge_points、library.submit_toc。旧工具仅在旧注册及测试路径出现。前端继续走练习、资料导入与目录确认的业务接口，章节内容由任务授权。
- 移除 library.knowledge、library.vocabulary、library.articles、library.sentences、library.exercises、library.material。课程提炼使用[独立 MCP 目录](../apps/gateway/src/modules/library/mcp/textbook-mcp-catalog.ts)与[章节作用域](../apps/gateway/src/modules/library/mcp/textbook-mcp-scope.ts)。事务、冲突重放、跨章引用、迟到写入和八种练习形态直接在现用路径测试。

**其他代码和数据边界**

- 移除 ResponsesAdapter 及其静态答复。I0 沿用主线直连 ACP 的行为，已移除旧快查路由。普通回合与队列统一消费 [TurnExecutionSummary](../packages/protocol/src/schemas/turn-summary.ts)。旧的 agentOutcome、codexOutcome、agentFailureMessage、codexFailureMessage 停止双发。存量记录的来源标识仍可读取。
- 新闻正文获取失败可使用真实 RSS 摘要，所有订阅源失败时不保存模板题。旧 offline_template 仅用于读取存量记录。另有用户主动使用的非新闻阅读入口，以本地模板组织日英韩文章。L2a 已校正来源与文案，仅保留历史 ai 分类键。
- 删除无消费者的 PDF 分块读取、测试样本辅助代码、重复的查询 Hook 和无效的数据库同路径复制逻辑。移除 Web 对 @assistant-ui/react 和 @yitom/chat-session 的直接依赖，其中前者仍由 @yitom/chat-ui 引入，后者已从锁文件退出。卡片与声调图改为直接导入 @lexdistill/flashcards/render，移除 learner-core 转发层。
- 保留现用 PDF 直读、运维与验收脚本、测试资料生成器、文库公共类型契约。codex-acp 由适配器池动态解析，fontkit 用于生成 PDF 测试样本。保留旧数据目录、环境变量、数据库迁移、历史题目和会话读取。清理不操作用户学习库。

### C3 验收

- 首轮运行时外观测试仍断言 6 个导出。改成逐一比对 3 个 ACP 导出后，16 个文件 120 项通过、3 项联网测试跳过。迁移章节测试后保留实际 MCP 事务覆盖。
- 接口收拢时类型检查发现包边界测试正则转义和队列旧参数问题。新增出题测试最初被日语讲义锁拦截，两个传输层的跨模块类型引用也未通过边界检查。测试改为先完成讲义，用协议校验题目和难度，两个入口调用同一业务命令，未放宽门禁。运行 bun test --timeout 20000 quiz-generation-entrypoints.test.ts package-boundary.test.ts turn-summary.test.ts module-boundaries.test.ts gateway-websocket.test.ts，82 项通过。
- 2026-12-16 用 bunx knip@6.56.0 --no-progress --reporter compact --no-exit-code 对照源码与装配结果复核。仍提示的 16 个文件为 2 个手动检查脚本、4 个 PDF 样本生成文件、1 个文库类型入口、4 个数据库运维脚本和 5 个假名语音脚本。dev 是 Bun 工作区的脚本名。两项依赖提示见上文。未引用的导出及类型提示含包公共接口、组件库导出及模块内部使用的声明，未作整批删除。
- bun run typecheck、bun install --frozen-lockfile --ignore-scripts、bun --filter @lexdistill/web build、git diff --check 通过。Web 生产构建仍有大分块警告。内存网关实测 26 个常驻名称全部与上表对应。
- 2026-12-16 最终执行 `bun run test:all`，共 338 个文件，1,905 项通过、7 项跳过、0 项失败。跳过 3 项实时新闻与 4 项桌面窗口测试。删除旧实现的专属测试后，计数与 C2 不同。未调用真实模型、安装 Tauri 产物、接入 Pi 或升级 ACP。

## 4. ACP 和语音的实际边界

I0 基线为 `@yitom/acp-client@0.3.0`。A2a 与 A2b 将 Gateway 固定到 `0.4.9`，对话、模型选项探测与教材请求统一通过 [SDK 入口](../apps/gateway/src/infrastructure/acp/client.ts)。真实模型和安装包按台账单独验收。

**历史对照，仅适用于交接分支。** 当时项目声明 `^0.1.12`，锁文件为 `0.1.13`。本机独立仓库清单为 `0.4.7`。此次核验的 [npm 正式发布包 0.4.8](https://registry.npmjs.org/@yitom%2facp-client/0.4.8) 对应提交 `ff14f3b`。以正式包随附的 [API 说明](https://github.com/yitom486/acp-client/blob/ff14f3bcb70fdb30159ea1f7740257bfd93e8c2d/docs/api-reference.md) 和类型声明为准。未更换产品依赖。

在临时目录校验正式包完整性并安装，使用 TypeScript 的内存路径映射仅替换 Gateway 的 SDK 声明，保持其余工程引用不变。得到 19 条缺失导出诊断，涉及 5 个文件。这些诊断不能作为当前 0.3.0 的错误清单。

| 文件 | 诊断数 | 迁移关切 |
| --- | ---: | --- |
| [acp-adapter-pool.ts](../apps/gateway/src/infrastructure/acp/acp-adapter-pool.ts) | 4 | 自定义供应商配置、环境与目录 |
| 旧批处理接线（已删除） | 9 | 运行时发现、启动参数、代理和批任务 |
| [acp-conversation-ledger.ts](../apps/gateway/src/runtime/acp-history/acp-conversation-ledger.ts) | 1 | 默认数据目录及历史可见性 |
| [runtime-catalog.ts](../apps/gateway/src/runtime/router/runtime-catalog.ts) | 2 | 供应商状态和授权探测 |
| [agent-routes.ts](../apps/gateway/src/transport/http/agent-routes.ts) | 3 | 配置读取、保存与清除 |

升级工作先用公开 SDK 与插件接口验证一个交互会话和一个批任务。若稳定入口缺能力，回到原组件补齐并正式发布。避免使用开发机路径或把不稳定的 internal 入口扩散到业务层。迁移时检查旧历史目录、模型选择、代理、权限、成本和中断收尾，按通过验收的固定版本交付。

**A1 修改前的中断风险。** [Gateway 控制处理](../apps/gateway/src/runtime/handlers/control-handlers.ts) 停止本地流并调用 interrupt，未等待结果就返回 INTERRUPTED。[当前 ACP 适配器](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) 的 interrupt 已调用 handle.cancel()，steer 仍明确返回不支持。现有代码不能据此确认引擎停止。优先测取消后是否仍有工具调用、写入、音频播报或在途任务，再决定具体适配方式。

| 能力 | 建设顺序与验收 |
| --- | --- |
| 原生语音输入 | 新 SDK 可通过 prompt 或 steer 的 blocks 传音频。按会话、换模型后重新读取 audioPromptSupport。supported 可发送，unknown 保留未知并单独验证，unsupported 与 transport-unavailable 明示原因。audioFallbackText 仅使用调用方提供的文本，SDK 不自动转写。发音评测不可用文字代替录音 |
| 教学对话 | 先验证按键说话、接收语音、导师回答、朗读和追问。先停播再确认模型取消。测首段回复延迟、误打断、异常断开、麦克风释放和单次费用。双向持续对话单独验收，需要时再比较专用实时通道 |
| 专业发音纠正 | 单独评估英语音素与重音、日语长短音、促音和音高。反馈要能定位音频片段、给出示范并支持重录对比。准备用教师标注的样本检验一致性和误报，噪声大或证据不足时不评分。明确录音发送对象、保留策略和删除入口 |

## 5. 模块边界与教学决策

继续采用模块化单体，保留本机 Gateway、SQLite 与桌面壳。在现有包中明确以下职责，不为每一行新建一个服务。

| 职责 | 维护的事实 | 可以做的决策 | 不能代替的职责 |
| --- | --- | --- | --- |
| 学习目标与计划 | 用户目标、时间、教材偏好、排入的活动与中断点 | 校验导师方案，保留已完成项，安排下一项 | 不把考试目标当成已取得的成绩 |
| 导师与教学编排 | 本次教学目的、上下文和建议 | 根据证据选材料、提问、解释、追问、调整未执行部分 | 不直接写分、改熟练度或绕过用户设置 |
| 学习活动 | 任务说明、题目或情景快照、尝试、反馈及状态 | 校验回答、组织批改、限制重试、确认完成 | 不根据模型的一句“已完成”更新进度 |
| 学习记录与复习 | 已确认的学习结果、错误、复测与排程 | 汇总趋势、挑选到期内容、给导师提供可追溯证据 | 不依赖聊天历史重建正式记录 |
| 语言与考试 | 语种、词典、语法、语音特征、考试题型和评分规则 | 判断语言特有的约束，给出有依据的专项反馈 | 不把考试名称和语种写死在通用活动流程里 |
| 资料和运行服务 | 新闻、教材、文件、运行时、模型会话、音频设备 | 处理来源、访问、调用、限额、取消和清理 | 不自行选择教学目标或授予模型写权限 |

**一条活动的推荐执行顺序**

1. 读取当前目标、可用时间、到期复习、薄弱项和已选资料。筛掉尚未授权的工具和不可用的模型能力。
2. 导师提出少量有顺序的活动。每项包含目标、理由、预估时长、来源、操作类型、完成条件及所需能力。资料引用必须可以查证。
3. 后端检查时间、出处、题型、可用能力和成本设置。保存本次安排和活动标识。用户可替换单项，保留已经完成的内容。按教材模式将章节范围作为明确约束。
4. 打开活动后，导师基于当前题目或句子回答问题。随问默认不改变计划，不把提示后的跟读或复述算作独立达标。用户明确要求换练习时再调整安排。
5. 由练习模块确认答案和评价依据。一次提交只写一次，模型超时保持待处理或可重试。对于纯对话，保存用户同意保留的练习结果，缺乏可靠评分依据时仅提供定性建议。
6. 下一项训练根据本次结果变化。例如，答错新闻推断题后先定位原句，再用不同材料练相同推理。第二天的复测与当天在提示下答对分开统计。

**扩展到其他学科的检验方法**：用一道代数题走查“目标、活动、尝试、反馈、复测”。该过程应能在不提供目标语言、假名、词条、音高或 JLPT 等级的情况下描述。表达式等价判断属于数学，词形和发音属于语言，提交、取消、重试与结果归属可复用。当前仅在新接口中守住边界，保留已有语言档案，不提前建设数学模块、插件市场或通用题目引擎。

## 6. 按可验收成果排序

| 顺序 | 交付内容 | 通过条件 |
| --- | --- | --- |
| 0 · 基线与清理 | 本次盘点、清掉旧判分入口、共享教材导入校验与目标类型 | 旧事件拒绝且无数据变化，现用入口测试通过。记录版本差异与未实测范围 |
| 1 · P0 可靠的 Agent | 先验证停止、拒绝、重试与迟到回执，再判断是否需要继续升级 SDK。运行时配置、会话历史和批任务分别做回归 | 引擎未确认取消时不显示成功。用户模型和思考档位生效，历史仍可读，一个交互任务和一个批任务在正式依赖上实跑，退出无遗留进程 |
| 2 · P0 目标与今日学习 | 在现有档案上设计日常交流与考试目标共存方案。优先日语交流兼 N2，英语交流兼 IELTS。首次打开有可开始的活动 | 旧档案可升级和恢复，未设置目标分或考试日期保持未知。无教材也可开始，支持调整时长、替换、暂停和继续，重启不重复生成 |
| 3 · P0 完成一次真实教学 | 以一篇日语新闻串起来源、阅读、听力、推断题、随问、订正和下一次复测。并用一章教材验证同一流程 | 两种来源均可回溯。作答保存失败不记完成，重复提交不多计。学情能说明为什么下次安排某项训练 |
| 4 · P1 语音与情景 | 在第 1 步做单轮原生录音验证。随后接入连续追问、跟读重录、打断和错误恢复 | 对比支持与不支持音频的运行时。实测用户中途打断、换模型、断网、拒绝麦克风权限、退出与重入。语音不可用时保留文字学习入口 |
| 5 · P1 考试专项与专业纠音 | 在基础目标和活动可用后补充 IELTS 听说读写、N2 语言知识与阅读听力的专项任务、量表和复盘。发音评测独立校验 | 题目与目标技能可追溯，学习建议和模拟估分明确区分。验证不同口音、设备与噪声下的反馈，证据不足时允许不下结论 |
| 6 · 发布验收 | 从第 1 步开始维护安装回归，最后用干净环境验收桌面产品 | 新装、旧库升级、备份恢复、无凭据启动、已有资源学习、真实模型、音频、异常退出与重启全部有记录 |

语音试验逐次记录所选运行时、模型、输入方式与是否使用转写。测试不保存真实凭据或用户原始录音。

## 7. 首轮验证基线（C1）

- 原工作区部分依赖链接仍指向旧项目目录。首次 Web 构建因此解析到错误的 tslib 版本。按原锁文件强制重装后，Web 生产构建通过，仍有大分块警告。重装后复测相关 96 项通过，冻结安装无变更。未改动锁文件和产品依赖版本。
- 相关测试两组分别通过 55 项和 41 项。类型检查通过。全仓 `bun run test:all` 覆盖 339 个测试文件，1,915 项通过、7 项跳过、0 项失败。两组相关测试已包含在全仓范围内。
- 7 项跳过包括 3 项实时新闻源测试和 4 项桌面窗口相关测试。真实 Agent、原生语音、专业纠音以及安装包交付没有在本次受控测试中验证。
