# LexDistill 桌面版能力盘点与开发计划

2026-12-17 · 整合基线为主线 `db4ecc08` 和清理分支 `a5792361`。产品方向来自用户，里程碑与验收顺序为建议。当前候选状态见交接台账，尚未公开发布。

## 交接台账

此表是桌面版跨 Agent 交接的唯一进度表。第 1～6 节说明目标和依据，第 7 节保留历史验收。先读本节，再按任务进入对应源码。涉及 Pi 时先读 [运行时选型记录](agent-runtime.md#pi-组件评估)。

**V2 已验证双轮原音、录音清理和本地音高对照，教师标注对照待验证。E1 专项训练已完成。S1 桌面更新进行中。** 2026-12-16，从 origin/master a2211693 接手。A1、A2、O1 已完成。模型统一由 @yitom/acp-client 0.4.11 管理，ChatGPT 使用 SDK 内置 codex-native，旧桥 ID 仅用于偏好迁移。CLI 0.177.4 通过已登录 ChatGPT 的 gpt-6-luna low 实测两步传码、恢复后写入、教材整章事务、中断和全局词及教材行讲解。原生 ChatGPT 已加入固定词汇工具运行时清单。用户已授权本项目真实模型验证，常规门禁仍跳过外部模型请求。D1 采用 SQLite v002 对账，未决请求需用户确认，强制覆盖也不会自动重发。暂不引入 Pi Durable。Gateway 独占任务调度，H1 未触发。第 3 节 C3 验收与第 7 节是历史数据，整合后的状态见下方 I0 验收。

**下一项。** Rust 迁移 RC8 已在 Linux 验证无网关补记、打卡和重启回读。下一步建议 RC9 迁移技能指标读取与学情雷达，核对语种隔离和未测技能。AI 功能独立重建。AS6、AS7 已用真实模型和合成记录核对自动带练与回忆恢复。AS8 由用户实际体验，观察自动换句、学习效果复盘、跨专题汇总与归档、自然跨日复习与重启续答。MCP3 已通过本地门禁与真实模型联调。待在安装版中核对主聊手动审批、界面执行与回执的完整链路。Merge Voice 正式发布后再锁定 npm 和 Rust 依赖，核验真麦克风、实时服务和连续打断。H5 已统一到 Hono 5.0.3。AC2 的 Linux 解包桌面程序已通过真实 Codex 联调。AC1、QT1 还需在主聊天与导师面板分别触发审批，核对归属与处理结果。AP18 的 v0.3.0 仍是草稿。按用户要求停止请求 macOS 运行器，保留现有产物。AP19 已增加并行构建和平台补发，待 GitHub 验证只读模式。AP16 已完成本机桌面试用。继续用独立材料盲测，重点看跨页听力、双语辅导、知识点合并、首次清点与正文同漏、重复项和人工介入比例。整本连续运行、断网恢复及干净系统安装仍需另验。

**题目质量。** Z1 至 Z3 已核对导入边界与 AgentPools，完成 AI 题面校验、讲解报错区分和三语事件归属对照。后续扩展人物、动作、否定和时间条件的独立题目审核，保留人工批准。Y1 至 Y3 已完成 54 组回放、33 道题对照和其中 12 道原生盲答。按[多语评测说明](learning-evaluation.md)收集独立人工标注，当前 0/33。另请评审者核对推荐与等待时机。下一步按[学习者模型](learner-model.md)核对真实随访中的独立首答、同题纠正及跨材料表现，评估样本覆盖和误判。真实随访需单独记录当时的自评，当前档位也可能来自定级。继续用多语人工标注样本测量盲答误拦截与漏检。保留逐题确认。公网验证仍需正常解析环境，见下方 M2。

**近期进度。** P1 至 P3 分项推荐、选段授权与回归。N1 至 N3 分项学习阶段和本机原文库。M1、M3 已通过本地门禁和合成材料原生验证。M2 已实现，正常公网 IPv4 DNS 下的真实链接读取待验收。优先用有权使用的 CSV、JSON 和网页核对网址、预览、修订去重与内容抽取。当前环境对公开站点返回 198.18 保留地址，未放宽校验。已支持独立保存和单段或多段预览。保持少量内置题。

**上一阶段。** [学情与题库 Beta](beta-learner-evidence.md) 的 B0 至 B7 已完成首轮实现和 Linux 交付评估。候选 `rc/desktop-beta` 基于 `b26514e`，包含此前 UI3k、UI4 和 S1 的本地工作。本轮使用 `@yitom/acp-client` 0.4.9、`codex-native` CLI 0.178.0，文本选 GPT‑6 Luna low，仅合成原音测试明确选支持音频的 Astra。普通对话不自动注入画像。先读[题库与测验指南](user-guide/assessment.md)、[学习者模型](learner-model.md)和[工程手册](engineering-runbook.md)。建议先在 Linux 小范围试用，记录独立首答和至少 24 小时后才开卷的新材料表现，再验证预测与校准。当前尚无足够真实学员样本来判断学习效果或跨考试估级。

**发布前。** UI2 的[工作台与阅读交互](desktop-interaction-design.md)已通过 Linux 安装验证。UI3 的原生批改与恢复、UI4 的系统 IBus 和快捷键、S1 的 Ubuntu 22.04.5 及 Fedora 44 容器安装与换机备份已复核。使用含媒体的 Anki 闪卡时应[另存库外原件](db-backup-recovery.md)。后续需在有实体设备的桌面验证系统权限、录音和快捷键占用，对照教师标注，并独立验证签名升级、重启及其他目标平台。本次尚未提交、推送或发布。历史 [UI2 CI](https://github.com/yitom486/lexdistill/actions/runs/49774794460) 和 [UI3 CI](https://github.com/yitom486/lexdistill/actions/runs/49793559199) 仅覆盖旧提交，后续候选提交后需重跑远端 CI。

**A1 修改前的切入点。** 主线 `db4ecc08` 的 ACP 适配器已经调用 `handle.cancel()`，但网关仍使用 `void agentSession.interrupt()` 并立即返回 `INTERRUPTED`。先在 [流式测试](../apps/gateway/src/__tests__/agent-streaming.test.ts) 用受控适配器模拟中断成功、拒绝、超时及迟到事件。沿 [回合控制](../apps/gateway/src/runtime/handlers/control-handlers.ts) → [流式回合](../apps/gateway/src/runtime/handlers/turn-handlers.ts) → [ACP 会话](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) 分别验证请求送达、引擎停止与工具收尾。

### 如何续接和回写

1. 先读根目录 AGENTS.md，运行 `git status --short --branch` 和 `git log -1 --oneline`，核对工作区。基线 `6ed996b4` 早于 C1 至 C3 清理。交接分支已退役 `docs/tech-debt-cleanup-plan.md`，不要用旧清单覆盖此表。
2. 找到前置项已满足的任务，把状态改为“进行中”，填入日期、负责人和本次范围。已有负责人时先对齐进度。任务较大就拆成 A1a、A1b 等子项，保留父项，分别标记。
3. **每完成一个子项立即回写**，标注“已完成”“待验证”或“受阻”。同时在下方记录改动位置、测试命令与结果、未验证项和下一步。测试失败记录首个失败原因及复测结果。标记完成以该行验收条件为准，受控测试、真实模型和安装包验收分开记。
4. 离开前更新“下一项”和交接记录。受阻时写清继续条件和可以独立推进的任务。按 [工程手册](engineering-runbook.md) 检查工作区、测试和进程。只在本机留下日志不能代替仓库内的结论。

| ID | 状态 | 前置 | 工作与完成条件 |
| --- | --- | --- | --- |
| RC1 | 本地对照通过 | v0.3.2 | 独立 Rust FSRS 调度与 TS 逐字段回放。2026-12-19 Codex 已加入 CI 检查，尚未运行远程 CI。 |
| RC2 | 本地通过，待真机 | RC1 | 2026-12-19 Codex，手机离线复习和桌面只读回放共用 Rust 核心。桌面直接调用 Rust 备份，评分切换见 RC3。 |
| RC3 | 本地通过，待安装验证 | RC2 | 2026-12-19 Codex，桌面 HTTP 和 MCP 共用 Rust 评分事务。独立 Gateway 保留 TS 写入用于运行与对照。 |
| RC4 | 本地通过，待安装验证 | RC3 | 2026-12-20 Codex，默认档案读卡和评分直接调用 Rust。Linux 断开 Gateway 后可建库、复习和重启续练。 |
| RC5 | 本地通过，待安装验证 | RC4 | 2026-12-20 Codex，默认档案和今日进度直接读取 Rust 快照，本地复习可临时切换语种。 |
| RC6 | 本地通过，待安装验证 | RC5 | 2026-12-20 Codex，Rust 原子保存默认档案设置和主语种，保留并发复习计数，拒绝设置冲突。 |
| RC7 | 本地通过，待安装验证 | RC6 | 2026-12-20 Codex，默认桌面档案使用 Rust 查询学习历史，学情页与本地复习共用日历。 |
| RC8 | 本地通过，待安装验证 | RC7 | 2026-12-20 Codex，补记与真实评分共用 Rust 活动统计，拒绝重复提交和跨日旧请求。 |
| RC9 | 建议下一项 | RC8 | 迁移技能指标读取和学情雷达，核对三语隔离、无数据和未测技能。 |
| AS8 | 待用户体验 | AS7 | 用户负责安装版实际体验 |
| AS7 | 本地通过 | AS6 | 用延时换句回忆评估教学效果并调整后续策略 |
| AS6 | 本地通过 | AS5 | 主聊从优先目标找新材料，核验出题，接续反馈 |
| AS5 | 本地通过 | AS4 | 2026-12-18 Codex，主聊按语种汇总专题追问和已核验的练习表现，隔离对话内容 |
| AS4 | 本地通过 | AS3 | 2026-12-18 Codex，根据主聊多轮练习证据调整优先级、题型与复习时间，提供滚动一周计划 |
| AS3 | 本地通过 | AS2 | 2026-12-18 Codex，主聊核对知识点与例句、发现新闻摘要、选择与无提示填空分层复习 |
| AS2 | 本地通过 | AS1 | 2026-12-18 Codex，主聊填空作答反馈、重连恢复、换句复习及独立计量 |
| AS1 | 本地通过 | MCP3 | 2026-12-18 Codex，主聊根据练习记录选下一步，检索本地资料、核实出处与生成练习 |
| MCP3 | 本地通过 | M2SDK | 工具写入真实性、按需发现、权限与界面回执 |
| MV | 本地预览，待发布及云端实测 | M2SDK | merge-tts 的 Rust 实时语音模块，验证授权隔离和取消清理 |
| M2SDK | 本地通过 | H5 | 会话工具与教材任务统一使用官方 MCP TypeScript SDK v2 |
| H5 | 本地通过 | AC2 | 网关、Web RPC、语音子应用与 MCP 使用同一个 Hono 5，验证构建与桌面随包功能 |
| AC2 | Linux 桌面包联调通过，双面板审批待验 | AC1、QT1 | 真实模型验证题目工具、专题隔离与会话控制，收拢普通和排队消息的重复逻辑 |
| AC1 | 桌面协议已验证，面板审批待验 | QT1 | 2026-12-18 Codex 对齐 ACP 0.4.10 与 TurnForge 0.1.4 的实时能力、追加指令、审批和对话控制 |
| QT1 | 桌面协议已验证，面板审批待验 | A2 | 题目追问进入学习页，专题按学习者、语种、运行时和题型续接。核对本轮 MCP、自动审批和主对话隔离 |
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
| V2 | 待验证 | V1、L2 | 已验证合成录音连续对话、原音与文字记录隔离、停止、轨道释放及有效频段。待实体设备和教师标注对照，暂不评价真人发音。 |
| E1 | 已完成 | L2 | IELTS、N2 专项题型及评分依据与日常练习分开，模拟反馈可追溯 |
| UI1 | 已完成 | S1 | [首轮交互](desktop-interaction-design.md)已完成首次设置、今日学习和设置分区，6a86c9f 已通过 Linux CI。 |
| UI2 | 已完成 | UI1 | 已实现四组导航、明暗工作台、阅读引用、助教停靠与语种隔离。Linux 隔离安装态已用 GPT‑6 Luna 复核中断、返回原位和迟到消息。 |
| UI3 | 待验证 | UI2 | Linux 安装版已验证阅读与写作草稿、真实 Luna 批改去重、回执、重装恢复及虚拟音源。仍需验证实体设备授权、录制和退出。 |
| UI3k | 已完成 | UI3 | 阅读重开恢复来源、篇目和题目。学员及语种隔离、断线重开及避免重复交卷已通过 DOM 与独立 WebKitGTK 验证。安装体验收归 UI3。 |
| UI4 | 待验证 | UI3k | 首页续学、学习历史、快捷键、本地门禁和 WebKitGTK 重开均通过。Linux deb 同版本重装、虚拟 X11 键盘与草稿恢复已验证。已验证系统 IBus 拼音，真实桌面快捷键冲突及其他平台待核对。 |
| S1d | 已完成 | S1 | 桌面启动仅使用 Tauri 分配的端口，启动慢或地址协商失败时阻止业务请求并提供重试。 |
| S1d Windows 端口 | 本机已验证 | S1d | 2026-12-19，`gateway_port.rs` 优先使用系统端口，不可用时在 49152–65535 随机试绑回环地址，最多 32 次。Windows 动态范围 1024–15000 下原逻辑成功 0/32，修复后 32/32。Rust 库 16 项、平台 12 项、类型检查、依赖扫描、隔离 Gateway 冒烟通过。0.3.2 本机 GNU 构建仅生成 rlib 和 EXE，带 WebView2Loader.dll，沿用原装 Gateway。测试副本与原快捷方式两次启动均通过健康检查并进入「选择学习起点」。正式签名安装包及干净系统待验。 |
| S1 | 进行中 | 本次拟发布功能 | Ubuntu 22.04.5 和 Fedora 44 空白容器已验证安装与恢复。已验同版本重装、关闭、单库备份、迁移及离线操作。待物理桌面、系统授权、跨版本签名升级和其他平台。 |
| B0 | 已完成 | 方案确认 | 分析缓存隔离、未知计数、初次误判与从导航打开组卷。 |
| B1 | 已完成 | B0 | 证据可回放、阅读首见与重试分离，历史缺字段为未知。 |
| B2 | 已完成 | B1 | 本地算法按证据分层，验证保持和新材料应用，离线对照。 |
| B3 | 已完成 | B1 | 有来源的文件题库、版本、预览、去重、作答和复盘。 |
| B4 | 已完成 | B3 | 大纲查缺、生成补题、覆盖校验和审核。 |
| B5 | 已完成 | B1 | 授权后按单次任务提供最小证据，预览、隔离和撤回。 |
| B6 | 已完成 | B2 | 可追溯的个人报告、离线复测与证据更正。 |
| B7 | 已完成 | B0 至 B6 | 已完成全量回归、条件项逐名核对、临时库恢复、真实运行与 Linux 交付评估。发布验收由 S1 跟踪。 |
| M1 | 已完成 | B3、B4 | 2026-12-17 Codex，按自选原文生成有依据的待审题，保留来源和原文。 |
| M2 | 公网待验证 | B3 | 2026-12-17 Codex，已实现公开 HTTPS 链接预览题库和学习材料。 |
| M3 | 已完成 | M1、M2 | 2026-12-17 Codex，桌面入口、逐题审核、合成材料实测和本机门禁。 |
| N1 | 已完成 | B6 | 2026-12-17 Codex，按独立新材料与间隔复测展示分项学习阶段。 |
| N2 | 已完成 | M1 | 2026-12-17 Codex，原文独立保存、分类检索和版本追溯。 |
| N3 | 已完成 | N1、N2 | 2026-12-17 Codex，桌面整合、回归与交付验证。 |
| P1 | 已完成 | N1 | 2026-12-17 Codex，按作答证据和材料曝光选题、预览及二次确认。 |
| P2 | 已完成 | N2 | 2026-12-17 Codex，同一份原文选取多段，确认后一次生成，逐题审查。 |
| P3 | 已完成 | P1、P2 | 2026-12-17 Codex，跨流程、真实模型与工程门禁。 |
| Q1 | 已完成 | P3 | 复现时间地点错配，增加本地检查。 |
| Q2 | 已完成 | Q1 | 单选题可选独立盲答与审核约束。 |
| Q3 | 已完成 | Q2 | 桌面可用性走查和质量回归。 |
| R1 | 已完成 | Q3 | 首次确认档案后当日计划与水平联动，保留作答与旧进度。 |
| R2 | 已完成 | R1 | 首次引导显式设置语种、目标、自评，首页说明与修改。 |
| R3 | 已完成 | R2 | 独立档案桌面走查、重启与门禁。 |
| T1 | 已完成 | R3 | 从独立首答错题追踪同版本跨日复测，不混入新题。 |
| T2 | 已完成 | T1 | 将仍错的考点纳入推荐，学情页区分自评、独立新题和重做。 |
| T3 | 已完成 | T2 | 三语数据边界、桌面走查与完整门禁。 |
| U1 | 已完成 | T3 | 同题独立重做成功后，按真实间隔分开观察同考点的新材料。 |
| U2 | 已完成 | U1 | 让推荐与分项进度展示换材料表现，核对选题、回执及原题定位。 |
| U3 | 已完成 | U2 | 三语、隔离档案桌面验收和门禁。 |
| W1 | 已完成 | U3 | 单列首答正确后延迟复测的表现，保留未测分母。 |
| W2 | 已完成 | W1 | 按分项预览最小画像，经确认生成讲解、下一步建议和一道待审题。 |
| W3 | 已完成 | W2 | 桌面接入、隔离档案走查与工程门禁。 |
| X1 | 已完成 | W3 | 日语和韩语跨日合成样本，原生定向练习与独立盲答验证。 |
| X2 | 已完成 | X1 | 从独立证据选出今日可练的一组，核对到期、已开卷和当日完成条件。 |
| X3 | 已完成 | X2 | 今日学习呈现可选建议、续答与完成依据，桌面走查和工程门禁。 |
| Y1 | 已完成 | X3 | 三语多轮作答回放，核对推荐时机、样本条件、难度与重点。 |
| Y2 | 已完成 | Y1 | 对照题干与选项的三语标注样例，排查误拦和漏拦。 |
| Y3 | 已完成 | Y2 | 可重复评测、独立人工盲评材料与统计，边界说明及门禁。 |
| Z1 | 已完成 | Y3 | 题库、教材导入与 AgentPools 评估，核对 Rust 运行时边界。 |
| Z2 | 已完成 | Z1 | 防止 AI 出题泄露答案、无效选项和空引用，验证整批回滚。 |
| Z3 | 已完成 | Z2 | 原生出题复核与统一门禁。 |
| AP1 | 已完成 | Z3 | 上游取消确认、租约隔离、资源释放与多语言门禁。 |
| AP2 | 已完成 | AP1 | 独立引擎交付、Native 运行时选择、版本与打包验证。 |
| AP3 | 已完成 | AP2 | PDF 混合页面逐页取材与完整性校验。 |
| AP4 | 已完成 | AP3 | PDF 试卷识别、题目与答案来源及人工审核。 |
| AP5 | 候选已验证 | AP4 | 教材和题库批量调度、取消、隔离及验收。原生试卷接入见 AP8。教材多轮任务待专项验证。 |
| AP6 | 已完成 | AP5 | AgentPools 0.2.0 打包与正式渠道验证，发布后按固定版本接入。 |
| AP7 | 已完成 | AP5 | PDF 试卷按原件、学习者与语种恢复已完成页组，防止重复调用。 |
| AP8 | 本机已完成 | AP6 | 固定正式依赖，接入原生试卷识别，验证随包启动、取消和恢复。 |
| AP9 | 本机已完成 | AP8 | 分离模型选项、建会话、请求至终态、释放耗时，验证教材章节工具权限、取消和重启恢复。 |
| AP10 | 本机已完成 | AP9 | 教材长批次、限流、取消与故障恢复。对照冷启动与热读，测量重复试卷页组请求的时延和峰值内存。 |
| AP11 | 本机已完成 | AP10 | 新 PDF 一键智能导入、异常转人工、保留专业导入。 |
| AP12 | 本机样本已验证 | AP11 | 扫描本目录、页码与第一课实际提取。原题仍有漏提，见交接记录。 |
| AP13 | 本机样本已验证 | AP12 | PDF 原书填空题单页定位、独立识别、确认和逐空计分。仅验证一组真实填空题。 |
| AP14 | 本机样本已验证 | AP13 | 题组完整标识、非 1 起号、缺标题时手动核对、相邻两页并读。真实英语教材选页通过，未验证全书。 |
| AP15 | 本机部分验证 | AP14 | 2026-12-17 Codex，教材 PDF 逐页清点、缺项补提、选择题答案检查与隔离实测。 |
| AP16 | 本机试用通过 | AP15 | 2026-12-17 Codex，教材同源按需查页、复核暂存记录和本机桌面试用。 |
| AP17 | GitHub CI 通过 | AP16 | 2026-12-17 Codex，[候选提交 e141ca9](https://github.com/yitom486/lexdistill/commit/e141ca942431453cc05d2ba5372e051df0b1b050) 的 [CI #10](https://github.com/yitom486/lexdistill/actions/runs/50084545405) 已通过，未发布。 |
| AP18 | 发布暂停，保留草稿 | AP17 | 2026-12-17 Codex，v0.3.0 对齐许可证和工作区版本，验证后通过标签发布。 |
| AP19 | 本地已验证，待 GitHub 复核 | AP18 | 2026-12-18 Codex，按主分支提交复用 CI、并行构建、按平台补发，保留完整版本更新入口。 |

### 交接记录

每次追加一行。需要跨多轮完成的任务保留历史记录，表内状态只表示最新进展。

| 日期 / 负责人 / ID | 实现或证据 | 验证与遗留 | 下一步 |
| --- | --- | --- | --- |
| 2026-12-20 / Codex / RC8 | [当日补记](../crates/lexdistill-storage/src/desktop/progress/manual.rs)接入默认档案学情页与本地日历。复用评分的活动统计，不生成排程事件。[三语对照和并发测试](../crates/lexdistill-storage/tests/manual.rs)加入 CI。 | 11 次补记与 Gateway 一致，覆盖闰日、连续打卡和中断。重复请求、跨日、事务回滚和并发真实评分通过。Linux Xvfb 无 Bun 和 Gateway，预设连续 2 天，补记答题和闪卡各一次后达到 3 天，重启保留。日语补记不改英语档案，评分事件为 0。全仓 2230 过、38 跳、0 败。Rust 工作区 20 项加 11 项对照，桌面 18 项加 2 项管道，移动壳编译、类型检查、Web 构建与隔离依赖冒烟通过。 | 仅默认桌面档案迁移。未运行远程 CI、安装包、Windows、macOS 或手机真机。 |
| 2026-12-20 / Codex / RC7 | [Rust 历史查询](../crates/lexdistill-storage/src/desktop/progress.rs)复用单日进度读取，接入学情页与本地复习。修复 Gateway 查日语时沿用英语目标的问题。 | [三语对照](../crates/lexdistill-storage/tests/progress.rs)覆盖 28 天、UTC 跨日、闰日、重复日期及未提交写入。Linux Xvfb 无 Bun 和网关，英语评分与重启均显示 1/10，切到日语为 0/10。模拟昨日重复记录后日历报错，清除测试重复行并重试后可查阅读明细。编译版 Gateway HTTP 验证目标、范围和重复记录。首轮全测中断，独立复跑 2230 过、38 跳、0 败。Rust 工作区 20 项加 9 项对照，桌面 18 项加 2 项管道测试，移动壳编译、类型检查、Web 构建和隔离依赖冒烟通过。 | 手动补记仍走 Gateway。桌面壳 lib.rs 单独格式检查存在原有差异，前后输出一致。未运行远程 CI、安装包、Windows、macOS 或手机真机。 |
| 2026-12-20 / Codex / RC6 | [Rust 设置事务](../crates/lexdistill-storage/src/desktop/progress/settings.rs)接入首次引导、档案设置及本地复习。临时预览不切换主语种。[三语对照与冲突测试](../crates/lexdistill-storage/tests/settings.rs)已加入 CI。 | 七次连续保存对照 Gateway。非法输入、回滚、重复提交和并发保护通过。Linux Xvfb 无 Bun 和 Gateway，从英语切到日语 N2，重启评分后为 1/24。模拟另一连接把目标改为 37 张，冲突后重读、保存、重启并评分为 1/37。缺网关时手动进入通过。回归测试发现直接按考试切换语种误报冲突，修复后全仓 2229 过、38 跳、0 失败。Rust 工作区 20 项加 8 项对照，桌面 18 项加 2 项管道测试，移动壳编译、类型检查、Web 构建与隔离依赖冒烟通过。 | 限默认桌面档案。历史、今日计划和雷达仍走 Gateway。未运行远程 CI、正式安装包、Windows、macOS 或手机真机。 |
| 2026-12-20 / Codex / RC5 | [档案与当日活动](../crates/lexdistill-storage/src/desktop/progress.rs)及[三语对照](../crates/lexdistill-storage/tests/progress.rs)接通。查阅其他语种保持原主档案。 | UTC 跨日、缺失档案初始化、重复活动拒绝、失败回滚、未提交记录隔离通过。Linux Xvfb 无 Bun 启动三次，英语累计 2 次、日语 1 次，评分后进度和队列更新。缺网关手动进入通过。修复 WebKit 卡面叠影和进度刷新覆盖编辑草稿，核对正反面。首次全仓两项失败，草稿修复及 Code Mode 超时原阈值复测后，全仓 2228 过、38 跳、0 失败。Rust 工作区 20 项加 5 项对照，桌面 18 项加 2 项管道测试，移动壳编译、类型检查、Web 构建与 sidecar 冒烟通过。 | 正式设置保存、今日计划和雷达仍依赖 Gateway。未运行远程 CI、正式安装包、Windows、macOS 或手机真机。 |
| 2026-12-20 / Codex / RC4 | [卡片与队列](../crates/lexdistill-storage/src/desktop/cards.rs)、[建库与对照](../crates/lexdistill-storage/tests/queue.rs)及[独立入口](../apps/web/src/components/review/LocalReview.tsx)接通。 | 原网关打开前对照 SQLite 结构和迁移记录，打开后核对英日卡片与次数。512 张分页、残留日志保护、失败回滚、刷新换卡遮盖答案通过。Linux Xvfb 只复制桌面可执行文件，两次无 Bun 启动评分不同卡片，完整性正常。普通启动缺 sidecar 也可手动进入并评分。全仓 2228 过、38 跳，Rust 工作区 20 项加 4 项对照，桌面 18 项加 2 项真实管道。类型、构建、移动壳编译与隔离依赖冒烟通过。 | 脱离网关限默认档案复习。桌面构建仍用 Bun，其他功能和旧库升级依赖 Gateway。未运行远程 CI、正式安装包、Windows、macOS 或手机真机。 |
| 2026-12-19 / Codex / RC3 | [桌面事务](../crates/lexdistill-storage/src/desktop.rs)与[宿主管道](../apps/desktop/src-tauri/src/review_pipe.rs)已接通。[三语对照](../crates/lexdistill-storage/tests/desktop.rs)用 SQLite 导出同源库。 | 初测旧 HTTP 可重放、日语卡错记英语，修复后专项 26 过。四处注入失败均回滚，并发仅计一次，跨日与目标通过。新脚本改用项目严格类型配置。全仓 2227 过、38 跳、0 失败。Rust 工作区 19 项另加 3 项对照，桌面 18 项另加 2 项真实管道。Linux 编译版 HTTP、源码 HTTP 和 MCP、隔离依赖冒烟通过。未运行远端 CI、安装包与其他平台。 | RC4 移出卡片读取与队列，保留桌面单一评分写入者。 |
| 2026-12-19 / Codex / RC2b | 从 `67a0fc9` 复用[手机预览](../apps/mobile)，原 v1 库保持不变。[Rust 评分](../crates/lexdistill-storage/src/mobile.rs)和[跨语言测试](../crates/lexdistill-storage/tests/mobile_contract.rs)已接入。 | 首测可提前 1 毫秒评分、可向孤立历史重填入门卡。修复后手机存储 7 项、界面 4 项和真实 TS 与 Rust 临时库往返通过。四档间隔改成必填后类型检查通过。先构建前端解决宿主缺少 dist。全仓 2223 过、38 跳、0 失败。Rust 工作区 19 项通过，另跑 2 项跨语言对照。桌面 Rust 17 项、Web 构建、依赖扫描和隔离 node_modules 的网关冒烟通过。Android ARM64 调试 APK 通过签名校验，无 Gateway。未验证设备、iOS 和远程 CI。 | RC3 对照桌面单事务及重试，另验断网真机冷启动。 |
| 2026-12-19 / Codex / RC2a | [Rust 快照和只读回放](../crates/lexdistill-storage)接入桌面备份和网关冒烟。 | 快照初测缺实现，补齐后 3 项快照、1 项回放和桌面 17 项通过。Linux 编译网关在线写入临时库，恢复后两次评分复算一致，材料和交卷计数核对通过。未验证安装版对话框。 | 接入手机离线事务，桌面继续由网关独占写入。 |
| 2026-12-19 / Codex / RC1 | 从 `8bc45ed` 新建 `refactor/rust-core`。新增 [Rust 核心](../crates/lexdistill-core) 和 [对照测试](../crates/lexdistill-core/tests/parity.rs)。首次运行 GOOD 学习步与 AGAIN 重学两项返回 InvalidInput，完成算法后通过。 | `cargo test --locked --workspace` 7 个单测及 1 个文档测试通过。调试和优化版 `--test parity -- --ignored` 在 UTC、上海、洛杉矶各 1,908 个状态逐字段全等，7 个错误结果一致。类型、格式、Clippy 和 Web 构建通过，`bun run test:all` 2,218 过、38 跳过。首次桌面测试提前执行，缺少网关文件，按顺序构建后 `smoke:sidecar` 和桌面 17 项测试通过。仅在 Linux 用合成数据核对，未切换生产写入。 | RC2 先接入移动端评分与历史重放。 |
| 2026-12-18 / Codex / AS7 | [教学效果评估](agent-runtime.md#自动带练与教学效果)从保留的延时换句填空重算。连续失误要对比，选对后撤选项，恢复一次先次日复查。 | 首轮 4 项缺效果回执和汇总。补齐后修复未导出回忆类型引起的声明构建失败。AS6、AS7 专项 119 过 3 跳，核心 403 过，全量 2217 过 38 跳，类型、Web 构建、扫描、sidecar 冒烟、Rust 13 过。study-adapt 另用真实模型、临时库与合成历史核对出题和回忆恢复，正式成绩不变。Ubuntu amd64 本地 DEB 在 apps/desktop/src-tauri/target/as7，沿用 0.3.1，34 个文件与暂存目录一致，SHA-256 已核对。未安装、运行或发布，AS8 留给用户。 |
| 2026-12-18 / Codex / AS6 | [主聊自动带练](agent-runtime.md#自动带练与教学效果)按需在到期目标和已观察技能中找未练原句，缺材料可换目标，预览与交付复查。 | 首轮没有候选材料，补测发现未到期目标可被提前出题。修正后覆盖三语、截断句、原文更新、多人隔离、手动额外练习及待答恢复。自动筛选有数量限制，新闻仍按原有授权。 |
| 2026-12-18 / Codex / AS5 | [跨专题教学记忆](agent-runtime.md#跨专题教学记忆)按用户和语种合并留存答疑次数与已核验练习。主聊只取专题摘要，保留原有任务顺序。 | 首轮测试缺专题统计，补齐后验证同技能不同题型、重做、辅助、自评和切换语种。专项 111 过 3 跳，核心 403 过，全量 2209 过 37 跳，类型、构建、扫描、sidecar 冒烟及 Rust 13 过。三个独立进程读取临时台账，60 轮保留 50 轮，归档后消失。首次真实测试档案等级填错，改为校验档案写入后 study-topics 通过。合成题随机编号未进入主聊，未写成绩。外部 assistant-ui MCP 握手及本地 MCP 关闭时有传输错误，学习工具调用成功，未复核安装版。 |
| 2026-12-18 / Codex / AS4 | [主聊长期复习](agent-runtime.md#主聊的长期复习安排)按会话重算 FSRS 间隔、题型与优先级，回执与未来七天安排共用同一逻辑，正式练习与闪卡独立。 | 首轮三个回归用例因只取最早一条、没有周计划失败。补测发现近期重复练习间隔不足和未展示日期漏计，首轮全量捕获当天纠正答案仍建议选择题，已修复，专项 94 项通过，3 项联网跳过。`LEXDISTILL_LUNA_PROBE=study-week bun test --timeout 280000 apps/gateway/src/__tests__/native-luna-gateway.test.ts` 真实模型两轮通过，10 项断言。只调用学习计划工具读取合成记录，未写入成绩。最终按工程手册复跑，定向 403 项、类型检查、全量 2205 项通过，36 项跳过。Web 构建、锁定依赖、脚本类型检查、供应商扫描、网关构建与冒烟、Rust 13 项通过。 | 安装版与自然跨日验证待做，尚无真实长期学习效果数据。 |
| 2026-12-18 / Codex / AS3 | [主聊自主安排练习](agent-runtime.md#主聊自主安排练习)新增教材知识点与引文核实、按回合授权的新闻摘要、选项乱序与按字母核对、提示后再做无选项填空。SQLite v15 保留旧待答题。 | 初始三项因缺工具和选题规则失败。修正持久层向上依赖、同题重试乱序。新闻实测首轮日语超时、韩语请求失败，主聊入口复核英日韩各五条。真实模型初次未核实摘要，复现后按同一引用与短语从原文取句。用 `LEXDISTILL_LUNA_PROBE` 单独运行 `native-luna-gateway.test.ts`，`study-choice` 四轮 27 项断言，`study-news` 英语公开摘要 11 项断言通过。时间只回拨合成记录 25 小时。专项 80 项通过，常规测试跳过 3 项联网。首轮全量捕获重试顺序失败，已补去重。按工程手册复跑，定向 403 项、类型检查、全量 2198 项通过，35 项跳过。Web 构建、锁定依赖、脚本类型检查、供应商扫描、网关构建与冒烟、Rust 13 项通过。 | 安装版、多语种真实模型出题及自然跨日体验待做。 |
| 2026-12-18 / Codex / AS2 | [主聊练习](agent-runtime.md#主聊自主安排练习)按用户、语种和线程保存待答原句，学习者直接作答后经 `learning.check_cloze` 反馈。满 24 小时换句复习，正式成绩和 FSRS 保持独立。 | 初始 3 项因缺回合绑定失败。补齐绑定、迁移和原文复核，修正迁移测试库未开启外键。真实联调先发现引言透露答案，再遇仅查错题本。对检索后的正文做核验并明确选题证据来源后，`LEXDISTILL_LUNA_PROBE=study-loop bun test --timeout 365000 apps/gateway/src/__tests__/native-luna-gateway.test.ts` 四轮通过，25 项断言。只在合成库回拨记录 25 小时。定向 52 项含日语文件库重开、跨用户隔离、流式正文与旧原文。按工程手册复核，定向 402 项、类型检查、全量 2191 项通过，34 项跳过。Web 构建、锁定依赖、脚本类型检查、供应商扫描、网关构建与冒烟、Rust 13 项通过。 | 安装版验证和自然跨日体验待做。 |
| 2026-12-18 / Codex / AS1 | 主聊复用今日练习和学情快照，增加 [next、search、cloze](agent-runtime.md#主聊自主安排练习)。修复文档切片归属、目录整书返回、只读出题允许入库。 | 初始 6 项失败，新增教材测试按既有契约补齐样题难度。手册定向 401 过，类型检查及全量 2184 过、34 跳过。Web、锁定依赖、网关冒烟和 Rust 13 项通过。最后补齐翻页及工具声明后，8 文件 48 项与网关类型通过。真实模型用合成英语学习档案主动选点，原句保留随机编号、正确引用标题、未透出答案或改动指标。三语和两种 Code Mode 组合用 MCP 客户端验证。未验收安装版、多轮教学效果或公网检索。 |
| 2026-12-18 / Codex / MCP3 | 主聊按需发现，Code Mode 限读。按活动回合审批，界面命令等待前端回执。复习与 HTTP 共用 FSRS 事务，计划预览和完成步骤分离，技能练习累计。 | MCP v2 默认工具清单的 JSON 从 8132 字符降到 1690。真实主聊最初误选浏览器，补充通用入口说明后自行读出合成卡片随机编号并请求导航。界面回执模拟，前端另经 WebSocket 测试。修正复习模块依赖断言后，定向 401 项、类型检查、全量 2175 通过 33 跳过、构建和网关冒烟、Rust 13 项通过。追加 25 个参数说明与评分重放断言后，定向 63 项及网关类型检查通过。安装版人工审批待核验，未发布。 |
| 2026-12-18 / Codex / MV | merge-tts 分支 feature/merge-voice 的 cf06e8b 迁移到 Hono 5，并提供独立 Rust 语音库。Tauri 本地验证副本直接链接，运行独立口语对练或把确认后的转写填回导师输入框，未引入新进程。 | 语音组件 35 项 Bun 测试、5 项 Rust 测试和 Clippy 通过。临时 npm 包在空目录挂载测试通过。单独的桌面预览 14 项 Rust 测试、13 项界面与录音测试、1 项工作线程分帧测试通过。测试采用模拟服务与麦克风。Linux DEB 解包启动、WebView 连接、网关冒烟、退出码 0 及两库快检通过。 | 语音库未发布，应用分支不引入本地路径。待验证真实 Gemini Live、实际计费、麦克风、回声和其他平台。 |
| 2026-12-18 / Codex / M2SDK | 移除 @modelcontextprotocol/sdk 和 @hono/node-server 覆盖，改用 @modelcontextprotocol/server、client 2.6.0。新协议按请求建服，现有有状态客户端仍由 v2 SDK 处理。工具参数保留 Zod 业务校验，教材请求 ID 和取消信号从 mcpReq 读取。 | 31 项专项与真实 Codex 导师 17 项断言通过。12 章并发 3 路，完整性正常、重放 0。首次全测发现一个伪造空 schema 的测试桩，换成真实只读工具后全测 2169 通过、32 跳过、0 失败。类型、Web 构建、冻结安装、SDK 扫描和独立网关冒烟通过。 | 真实 Codex 测试覆盖了现有客户端。指定 2026-07-28 的测试使用官方客户端。Web 构建仍有大分块提示。 |
| 2026-12-18 / Codex / H5 | 网关和 Web RPC 固定 Hono 5.0.3。gemini-tts-studio 0.3.2 与 MCP SDK 1.32.0 仍声明 v4，直接混装导致子路由类型冲突。根清单 overrides 统一 Hono 及支持 v5 的 @hono/node-server 2.1.13。空目录冻结安装确认四个入口解析同一份 Hono。 | 类型、SDK 扫描、Web 构建及 Rust 13 项通过。Linux DEB 内网关验证语音目录、默认值、追踪头、跨域预检、28 个工具、测评、FSRS、备份和正常退出。独立 Node MCP 握手、工具列表和调用通过。并发编译期间首轮引擎崩溃隔离报错且评分恢复超时，编译后全测 2168 通过、32 跳过、0 失败。 | 引擎崩溃用例单跑在 v4 基线 20 次失败 1 次，v5 下 10 次失败 1 次，仍需单独排查。未请求外部语音合成。上游支持 v5 后复核 overrides。 |
| 2026-12-18 / Codex / AC2 桌面包 | 从本地未签名的 Hono 5 Linux DEB 解包启动 Tauri，使用临时用户目录与 Xvfb，确认窗口和 WebView 已连网关。通过独立 WebSocket 客户端调用包内网关与真实 Codex。 | 首次临时 D-Bus 访问密钥服务超时，改用独立会话后，长材料末段、跨题续接、主聊隔离、分支恢复、回退和生成中追加全部通过。退出 0，两个 SQLite 库完整性快检与外键检查通过。 | 本轮未触发审批，也未逐项点击 UI。仍需验证双面板审批和干净系统安装。 |
| 2026-12-18 / Codex / AC2 正式包 | acp-client af62a74 的[主线 CI](https://github.com/yitom486/acp-client/actions/runs/50269875236)和[标签 CI](https://github.com/yitom486/acp-client/actions/runs/50270095677)通过，npm latest 0.4.11。网关精确锁定正式版本。 | 正式包 gitHead、发布摘要和冻结安装一致。独立安装后资源和权限冒烟通过。真实 Codex 验证分支恢复与回退、长文跨题追问与主聊隔离、生成中追加指令，共 43 个断言。本次未复现 CLI 退出时的 DELETE 报错。全测 2168 通过、32 跳过、0 失败。类型检查、SDK 扫描、Web 构建和 Linux 独立网关冒烟通过，内置引擎 0.4.11，28 项工具，退出码 0。 | 待验完整桌面安装包。Web 构建仍有分块体积提示。单独验证 SDK 的可选技能入口时，0.4.9 至 0.4.11 的 CommonJS 自动路径均指向构建目录，ESM 和显式 runnerPath 可用。导师使用网关的会话 MCP，不依赖此入口。 |
| 2026-12-18 / Codex / AC2 | 普通和队列回合复用审批、追踪与收尾。修复已过期的排队请求把手动审批改为自动的错误。原生 Codex CLI 0.178.0，合成材料，临时网关，低推理。 | 真实 MCP 读到首段以外的随机编号，换题重读且主聊隔离。生成中追加随机码得到实际回答。回退后首句复现 ACP_PROTOCOL_ERROR。网关对 DELETE 后的新初始化返回 404，现允许未撤销端点建立新连接。工具重新发现后，SDK 仍等待下一次发现。上游本地候选 af62a74 修复，418 项及两套 smoke 通过。隔离安装候选包，58 项聚焦测试与三项原生验证通过，真实回退后父编号保留、子编号消失。固定 0.4.10 的工作树类型、差异、前端 SDK 扫描、Linux 网关构建和 smoke 均通过，常规全测 2168 通过、32 跳过、0 失败。 | 正式包仍为 0.4.10，回退后可能超时。仅在发布授权和上游 CI 通过后升级。外部 CLI 退出时有延迟 DELETE 失败日志，桌面实机仍待核验。 |
| 2026-12-18 / Codex / AC1 | 升级正式包 @yitom/acp-client 0.4.10 和 TurnForge Controls 0.1.4。自由对话首轮后输入 `/agent`。确认后才回退会话，禁止通过对话操作回退文件。 | 初测追加被拒、切换审批未实现。受控 Pi 验证触发 E_ACP_CLOSE，已改为仅在独占且无新开请求时断开不支持关闭会话的客户端。聚焦 73 项通过。一次全测被 SIGTERM 中断，重跑 2166 通过、29 跳过、0 失败。类型、差异、Web 构建（分块大小提示）、冻结安装、SDK 扫描及 Linux 网关 smoke 通过。独立编译控制探针和内存库分支续接通过，确认下一轮只发往子会话。 | 验证真实模型与安装包，未迁移工作流和记忆库。 |
| 2026-12-18 / Codex / QT1 | 学习页内嵌追问和审批，网关按回合挂载三项只读工具，主历史只展示自由会话。继续固定使用 @yitom/acp-client 0.4.9。 | 初测复现短追问丢题。已修复通用截断回归、工具目录与阅读来源，换题、审批和 MCP 分项复测通过。导入超时用例首轮返回取消，未见本地开发进程，单测和整套复测均通过，根因未定。类型检查、差异检查、Web 构建、冻结安装及供应商扫描通过。全测 2161 通过、29 跳过、0 失败，补充查词无副作用与非法偏移断言后两组测试 8 项通过。Linux 网关构建及 smoke 通过，正常退出。 | 真实模型和安装包待验证，观察导入超时偶发失败与 Web 体积提示。 |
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
| 2026-12-16 / Codex / UI3k | 候选基线 `b26514e` 的 [Linux CI](https://github.com/yitom486/lexdistill/actions/runs/49815293539) 成功。[阅读位置](../apps/web/src/components/reading/useReadingPosition.ts) 按学员和语种记住当前来源及两类篇目编号，复用原有分题草稿。 | 首测本应回到新闻乙第二题，实为本地甲。修复后重建查询客户端的 DOM 用例 1 项通过，重开保留选项、切回本地保留原篇目、切换学员和语种隔离，0 次 POST。 | 补充存储故障、列表变化回归并执行工程门禁。 |
| 2026-12-16 / Codex / UI3k | 已补充列表重排、原篇移除、存储失败和恢复写入测试，同步交互说明。 | 定向 7 文件 23 通过、1 跳过。强制类型检查、差异检查、全仓 337 文件 1803 通过、18 跳过、0 失败、Web 构建和冻结安装 762 项无变化。保留分块超过 500 kB 警告。 | 在独立 WebKitGTK 中核对跨进程重开、断线及已提交回执。 |
| 2026-12-16 / Codex / UI3k | WebKitGTK 2.52 实跑 Web 生产构建、独立 Gateway 和临时 SQLite，四次独立进程均从阅读页进入。首测新库仅一篇英语材料，改用「创建练习」增加第二篇后重跑。 | 首次切回原篇做到第 2/3 题。重开恢复原选项，做完后在发送前注入断网，库中 0 轮。第三次重开手动核对，第 1 轮已入库，注入响应丢失，页面仍提示未确认。重启 Gateway 后第四次打开显示上次记录，0 次重发，库中仍只有第 1 轮。厂商扫描通过，两次 Gateway 均正常退出，临时目录已清理。 | 使用测试脚本指定阅读页和隔离端口，未测试 Tauri 安装包、系统断网或真实麦克风。后续在安装态验证 UI2、UI3 和 S1。 |
| 2026-12-16 / Codex / UI4a | 已完成今日学习的工作室与做题写作入口。复用原草稿校验与作用域，导航只带一次性入口标记。优先当前有内容的未批改题，再找待核对和其余草稿。 | 首次测试的语音替身缺少订阅、配置与播放接口，改为隔离无关客观题组件。复现首页无入口，修复后 today-resume DOM 17 个断言通过，覆盖档案未就绪、学员和语种切换、双入口、不显示答案正文、不自动发送及退出后正常做题。 | UI4b 阅读核对，随后执行完整门禁。 |
| 2026-12-16 / Codex / UI4b | 已完成阅读续学入口。共享阅读位置与轮次校验，仅有本机作答才启用对应来源查询。使用当前学员和语种核对原篇、上次成绩与选项。 | 首测选项已保存但首页未显示 Garden。修复后 today-resume DOM 26 个断言通过，覆盖只看未答、恢复原选项、列表移除和已有同轮成绩，0 次写请求。 | UI4c 工程门禁和独立 WebKitGTK。 |
| 2026-12-16 / Codex / UI4c | 首次按序通过定向 11 文件 27 通过、1 跳过、强制类型、差异、全仓 338 文件 1804 通过、18 跳过、0 失败、Web 构建、冻结安装和厂商扫描。 | WebKitGTK 首轮虚拟显示 DPI 未配置，报告负视口宽度。指定 96 DPI 后 1280 窗口成功恢复两个草稿，850 窗口切换深色时原生 SIGSEGV。独立空白页直接设置 colorScheme 正常，两种 startViewTransition 均退出 -11。 | UI4d 仅处理可复现的 Linux WebKit 过渡问题，复跑门禁和 WebKit 验证。 |
| 2026-12-16 / Codex / UI4d | 已在 canAnimateThemeSwitch 限定 Linux 与复现实例的 AppleWebKit 和 Version/Safari 标识，命中时沿用直接应用及保存主题路径。 | 新增测试先返回 true，修复后主题 10 项通过，包含 Linux Chromium 与 macOS 标识保持原逻辑。UA 特征可能对应多个构建，实际复现仅限 GTK Broadway 环境。 | 重跑完整门禁与深浅主题四进程验证。 |
| 2026-12-16 / Codex / UI4c | 修复主题后首轮扩展定向测试 37 通过、1 跳过、1 失败。reading-quote.dom 的 13 个断言后，TanStack Query 异步通知在清理 DOM 后访问 window。 | 未运行 live-dev。测试仅预置两语种篇目，新闻栏目仍发异步查询。补齐无关栏目缓存，并等待卸载前已排队的通知，保留所有原断言。 | 重复运行阅读引用，再从定向测试重跑工程门禁。 |
| 2026-12-16 / Codex / UI4c | 阅读引用独立进程连续 5 次通过，每次保留 13 个断言。定向 13 文件 38 通过、1 条实时新闻跳过。 | 最终依次通过 bunx tsc -b --force、git diff --check、bun run test:all（338 文件 1805 通过、18 跳过、0 失败）、Web 构建、冻结安装 762 项无变化和厂商扫描。保留大于 500 kB 分块警告。 | 用本次生产构建复测 WebKitGTK 主题和恢复。 |
| 2026-12-16 / Codex / UI4c | 生产构建在独立 WebKitGTK 2.52 以 96 DPI 打开 4 次。真实本机 Gateway 与临时 SQLite，使用内置英语练习和本地生成的写作题。 | 1280×840 浅色恢复原文第 2/3 题的选项和写作正文，交卷前注入断网，库中 0 轮。850×840 直接切换深色成功，续学区域无横向溢出。手动核对后模拟丢失响应，库中 1 轮。重启 Gateway 和 WebView，深色保留，首页只显示写作入口，原文有上次成绩，未重发，库中仍 1 轮。4 次均无批改请求。 | UI4 首页续学完成。仅验证 WebKitGTK 和受控网络故障，未验证 Tauri 安装包、系统断网和其他桌面平台。下一步安装态验证及历史记录、快捷键。 |
| 2026-12-16 / Codex / UI4e | 我的学情使用连续 28 个 UTC 学习日，支持按天查看阅读、听力、做题、卡片及订正。补记只采纳当前学员、语种、日期的真实回执，失败保留原计数，相关写入刷新历史。 | 原日历上海时区出现 3 个禁用的未来日期。新测试首轮读到了前一场景缓存，改为等待目标记录并隔离跨场景数据。radar-states 在上海、UTC、洛杉矶三次独立运行均通过 69 个断言，含无效记录、双击与失败后无虚假进度。 | UI4f 快捷键，UI4g 通过临时真实学习库验证补记与刷新。 |
| 2026-12-16 / Codex / UI4f | 指令面板与侧栏共用语种过滤，支持 Alt 或 Option 加数字 1～7 和现有 Ctrl/⌘ K，搜索可定位学习历史。用当前可用页面替换无绑定的 Tab 提示和未实际载入题目的固定教材、助词指令，缺少关联文档时明确提示。 | learning-commands 首测 Alt+3 未被处理。修改后 24 个断言通过，覆盖输入、按键重复、组合输入、弹窗、语种变化、搜索、方向键及卸载清理。 | UI4g 全仓门禁和 WebKit 联调。 |
| 2026-12-16 / Codex / UI4g | 对 UI4e/f 执行工程门禁，生产 Web 接本机真实 Gateway 和独立 SQLite。WebKitGTK 首次通过 Alt+7 补记，重启两端后用 Ctrl+K 搜索学习历史并回车进入学情。 | 范围 48 过 1 跳，强制类型检查和差异检查通过，全仓 1806 过 18 跳 0 败，Web 构建通过（大分块告警），冻结安装无变化，供应商扫描干净。双击只发 1 次，重开 0 次，SQLite 两次为答题 1、卡片 0。截图发现 850×840 指令弹窗起点在 450px，底部被裁，暂不通过布局验收。 | UI4h 修正指令弹窗定位，复测视口边界与列表滚动。 |
| 2026-12-16 / Codex / UI4h | 修正指令面板在 sm 断点沿用居中坐标却取消上移的问题。面板固定在顶栏下方，结果列表独立滚动，使用工作台语义色。 | 修复前 850×840 实测顶部 450、底部 1049，越界断言失败。修复后生产构建在 850×840 为 96～695，620×480 为 80～448，方向键回绕末项可见、搜索回车、重开和数据库复核均通过。使用合成键盘事件，未测系统快捷键分配。 | UI4i 最终门禁和安装态验收清单。 |
| 2026-12-16 / Codex / UI4i | 学习指南补充续学、UTC 换日、快捷键及补记失败时的核对步骤。安装态清单加入输入法、列表回绕和补记回执丢失。 | git diff --check 通过。追加 WebKit 计算样式检查发现按键操作文字与底色对比度浅色 4.43、深色 2.71，深色断言失败。 | UI4j 提升指令文字对比度，复测。 |
| 2026-12-16 / Codex / UI4j | 指令面板搜索提示、结果说明和按键帮助改用 ink-mute。补充真实网关写入成功后在 WebKit 中主动丢弃回执的测试。 | UI4h 范围 48 过 1 跳、强制类型和差异通过，全仓 339 文件 1806 过 18 跳 0 败。全仓运行期间仅调整了指令文字色类，另跑指令测试 24 个断言通过，随后 Web 构建含新色类（仍有大分块告警）、冻结安装和厂商扫描通过。UI4j 四次独立 WebKitGTK 运行均通过。底部操作说明对比度浅色 6.46、深色 8.74。双击答题补记仅写 1 道，闪卡写入丢回执提示未确认并刷新为 1 张，重开两端 0 次重发，临时 SQLite 仍为 1 道和 1 张。 | UI4 本地完成。Tauri 安装态需实测系统按键、切换输入法、跨进程恢复与权限。未提交、未发布。 |
| 2026-12-16 / Codex / S1e-1 | 复查安装态备份，发现桌面直接复制活动主库及日志，未接入已校验导出。先加固存储层，拒绝原库别名、原库日志和带旧日志的备份目标。复制前检查 WAL，复制时阻止并发提交，校验后原子替换。 | 首测旧日志目标被覆盖，前端还把取消转成字符串 null。修复存储后 5 例 24 断言通过，未改用户库。 | 接入不启动服务的备份进程，区分取消和失败。 |
| 2026-12-16 / Codex / S1e-2 | Gateway 单次备份使用 --backup-database，启动前分流，禁止创建缺失源库，不启动 HTTP，不运行迁移。首份 Release deb 隔离安装到临时根。 | Gateway 3 项 12 断言通过，含中文路径、拒绝原库和恢复原版本。首次 dpkg 缺 sbin，补齐 PATH 后安装成功。临时 dpkg 库无系统依赖，使用宿主的 GTK 和 WebKit，未做干净系统依赖验收。 | 接入 Rust 与设置页。 |
| 2026-12-16 / Codex / S1e-3 | 桌面壳接入一次性快照，关闭时保护运行中任务，取消返回 null，异常回执不报成功。无法获取应用数据目录时拒绝另建临时库。 | 范围 30 过，编译 sidecar 冒烟 25 工具及正常退出通过。首轮 tsc 在测试的 unknown 预期值处失败，改用确定的字符串期望。旧包隔离启动首轮只读挂载冲突、Xvfb GLX 崩溃，改用只读叠加和软件渲染后启动，网关 WS 已连接。 | 复跑门禁并测试实际换包、备份和恢复。 |
| 2026-12-16 / Codex / S1e-4 | 首份本地 Release 0.2.1 从隔离 dpkg 根目录通过只读叠加启动，使用独立网络、虚拟 X11 输入和临时 HOME，未注入页面脚本。 | 快捷键进入阅读、作答和写作，首页显示两项续学。点关闭返回 0，日志记录网关收到关闭及 WS 断开。Rust 11 项通过。新二进制已导出 1.5 MiB 的关库快照。 | 增加编译版热备份冒烟，复核同版本重装。 |
| 2026-12-16 / Codex / S1f-1 | 编译版冒烟增加网关运行时导出单文件和只读校验。更新恢复手册与草稿范围。 | CI 脚本类型检查和编译版冒烟通过，backup=verified。范围 30 过，强制类型与差异通过。全仓在 940 项通过后退出 143，日志 s1f-all.log 没有失败用例或完整汇总，最后进入 structured-textbook.dom，独立复跑 15 个断言通过。同期 Release 重建，未确认信号来源。 | 与打包错峰，重新完整跑门禁。 |
| 2026-12-16 / Codex / S1f-2 | 隔离根内重装含修复的 0.2.1，再次通过首页续学进入工作室与阅读。虚拟 X11 输入在学情补记 1 道题，设置页原生保存窗口分别测试取消和保存。 | 写作恢复 saved draft 共 11 字符，原阅读第 1 题保留 B。取消无目标文件，保存只生成单个数据库，界面回执路径正确，integrity_check 为 ok，7 条迁移及英语答题 1 道。两次关闭均退出 0。隔离网络下更新请求失败，未验证联网升级。 | 单文件恢复到全新档案，不继承 WebView 目录。 |
| 2026-12-16 / Codex / S1g | 从单文件恢复到未复制 WebView 的空白 HOME。用 Ctrl+K、上键两次及回车进入设置并核对学情。 | 显示英语答题 1/5，无尚未提交的草稿。原库和备份抽查 7 表相同，恢复后仅两个档案表 updated_at 改变，迁移 7 条、闪卡 4 条、文档 5 条、学习日 1 条，完整性通过，正常退出。门禁范围 30 过、强制类型和差异通过，全仓 1809 过 18 跳 0 败、Web 构建有大分块警告、冻结与扫描通过。无设备时 WebKit 未开启采集，已选默认麦克风仍建议切回默认。 | 纠正设备缺失提示，真实硬件和系统拒绝授权待测。 |
| 2026-12-16 / Codex / S1h-1 | 通过共用麦克风错误说明区分系统默认无输入与指定设备消失。指定设备失败保留偏好，不切换设备。 | 新断言先得到“改用系统默认”，修复后 r08-closure 4 项 45 断言通过，包含拒绝误判保护、延迟授权与资源回收。 | 复跑全仓，顺序打包并复测无设备的真实提示。 |
| 2026-12-16 / Codex / S1h-2 | 用已安装的 Gateway 在另一个临时副本中测试中文文件名、写锁和覆盖。 | 第一次导出返回 0，未提交事务持写锁时返回 3，旧备份 SHA-256 不变。选择原库返回 2。提交事务后重试返回 0，单文件只读还原答题计数 9，完整性为 ok，无 .tmp 残留。 | 等待最终门禁与同版本复测。 |
| 2026-12-16 / Codex / S1h-3 | 麦克风提示调整后按顺序完成工程门禁，日志前缀 s1h-。 | 范围 8 文件 31 过；强制类型和差异检查通过；全仓 339 文件 1809 过、18 跳、0 败，10928 断言。Web 构建通过但保留大分块告警，冻结 762 项无变化，厂商扫描干净。 | 使用本轮产物打包并复测。 |
| 2026-12-16 / Codex / S1h-4 | 最终 Linux 本地测试包 0.2.1（116.54 MiB，SHA-256 7605b4ac17c720e0bf6230b1cf5d93319477696f371dbb28cb89e673db85f4a6）重装同一隔离根，使用恢复档案启动。 | 设置里点击测试麦克风，WebKit 报告 0 设备，界面显示未找到可用麦克风、请检查连接，未开启电平采集。桌面及虚拟显示退出 0，网关收到关闭并断开 WS。隔离环境有桌面门户及 dconf 警告。测试包未生成签名更新产物。 | 真实桌面麦克风授权和拔插、输入法、助教中断、跨版本升级与其他系统待测；未提交推送。 |
| 2026-12-16 / Codex / Beta 方案评估 | 梳理 [学习证据、能力画像与题库提案](beta-learner-evidence.md)。区分普通助教、独立学情分析、组卷蓝图与外部导入。设计未获实施确认，本轮未变更数据库、运行时代码或画像上送策略。 | 定向 12 文件 76 通过、458 断言，日志 beta-profile-audit.log。另用模拟学员复现英语转日语命中英语缓存；三语种 GENERATION 守卫返回 TODAY，菜单均不可见；普通题首次错误即 WEAKNESS。尚未验证真实模型整卷、外部通用题库导入或测量有效性。 | 建议 B0 优先修复缓存与未知值，B1 用阅读新题复测验证证据，再扩展导入、蓝图与授权上下文。保留原 S1 验收项。 |
| 2026-12-16 / Codex / Beta 开始 | 用户已批准 [Beta 方案](beta-learner-evidence.md)，在 rc/desktop-beta 继续 B0 到 B7。 | b26514e，保留 UI4、S1 等工作区改动。无本项目 live-dev，初始 git diff --check 通过。 | B0a 先复现分析缓存和计数错误。 |
| 2026-12-17 / Codex / B0a 已完成 | Gateway 学习分析与 learning 快照先校验用户及语种，再按库、语种、目标、已读证据、模型和运行时验证缓存，过期回退也需匹配。只读统计完整到期卡，错题或排程读取失败即返回错误。 | learning-analysis、analysis-snapshot 首轮 5 失败（串语种、错用户、缺数据计零、空卡补种、非法语种）。复测修正两处夹具，默认 N2 改 N3、清空内存库自带样例卡，15 通过 77 断言，含 204 张到期卡。模型用受控适配器。 | Web 查询同步作用域和失败提示，再收拢技能标签。 |
| 2026-12-17 / Codex / B0b 已完成 | 默认分析请求只读取本地规则，显式刷新才调用模型。Web 按学员、语言、目标和模型区分查询，校验响应，取消自动重试。去掉上送的学员 ID，区分缓存和本地建议提示。 | 新增检查首测 4 失败，含缺语种、默认调模型、ID 外传。补全 Web 变更后二次复测 6 文件 32 通过 146 断言（b0b2）。仅单独组件与受控适配器，未启用普通助教画像。 | B0c 统一过少样本的练习标签。 |
| 2026-12-17 / Codex / B0c 已完成 | learner-core 统一普通练习、阅读、旧库投影及雷达的练习提示规则。首题不标强弱，连续两错仅作练习提醒，其他比例提示至少五次。展示答对数和分母，不改写历史记录。 | 首轮两项失败证实写侧与读取侧都误标。复测 7 文件 36 通过 182 断言（b0c），内存库旧标签行未变。该提示不区分同题，不能用于能力定级。 | B0d 从侧栏实测组卷，隔离语种和用户。 |
| 2026-12-17 / Codex / B0d 已完成 | 英日韩正式侧栏和守卫放行组卷，按用户、语种隔离任务，在 SQLite 限额前筛选。显示实际运行时，尊重已有模型偏好，模型不可用时禁止启动。 | 首测守卫退回 TODAY、侧栏无入口。补齐后从 AppSidebar 经过守卫、AppWorkbench、Hono 和 SQLite 完成受控 8 题卷，提交、英日韩切换、回查成绩通过。首轮 149 通过，类型检查发现 context-builder 桩缺计数接口，补齐复测 29 文件 160 通过 840 断言，强制 tsc 和 diff 通过（b0r）。 | B1 读取逐轮证据。整卷真实模型和交付门禁留 B7。 |
| 2026-12-17 / Codex / B1a 已完成 | 只读 practice-history v1 整合阅读整轮、复测、考试专项、普通练习和已判分组卷。按用户与语种读取，关联 bank_submissions 不双计首答，按来源和技能分组，输出分页引用和可复算的输入摘要。旧提示条件标未知，学员自评不计答对。 | 首测历史 API 404、仓储缺读口。接入后两文件 12 通过 117 断言（b1a1），包含临时 SQLite 重启完全一致、总写入次数不变、错配与破损回执、不输出个人原答或题面。 | 补齐待评和失效来源的处理。独立性需新任务条件，既有记录都不用于该估计。 |
| 2026-12-17 / Codex / B1b 已完成 | 学情读口补齐组卷中已保存未批改、批改失败两类状态。提交身份在批改前后保持稳定，归属检查同时关联试卷、任务及题目。 | 初测两项缺历史记录。修复后 4 文件 28 通过 278 断言（b1b），两类记录正确数均为 null，个人作答未出现在历史投影。 | B1c 新增可验证条件的英语阅读复测，给 B3 预留正式的来源和作答归属。 |
| 2026-12-17 / Codex / B1c 已完成 | SQLite v008 增量迁移及 Drizzle 表映射，新增不可变题目内容版本、来源修订、试卷和顺序关系。复合外键约束学员与语种。无旧表改写，不创建虚拟出题任务。 | 首测 v008 缺表 3 失败。复测 6 文件 22 通过 154 断言（b1c），v7 中途冲突整批回滚后可恢复，原练习不变。含已发布 v48 迁移、快照和完整性检查。所有测试为临时库，未打开个人库。 | B1d 以英语阅读为第一条显式作答与复测路径。 |
| 2026-12-17 / Codex / B1d 已完成 | 英语阅读 18 篇原创材料，网关按既有开卷记录选择三篇未见材料或指定原卷重练。冻结评分版本、隐去未交卷答案，带版本保存草稿，整卷本地判分与当日进度同事务，重放只记一次。 | 首测无路由无法解析 JSON；接入后临时库 HTTP 集成 1 项 43 断言（b1d1）。覆盖跨账户、错语种、伪造分数、草稿冲突、活动写入失败回滚、交卷重放和换材料。材料未做难度校准。 | B1e 接入证据，B2 首答、复习与跨日迁移分开。 |
| 2026-12-17 / Codex / B1e 已完成 | 新测验逐题生成稳定证据引用。按真实开卷顺序和材料指纹区分首次、重复和同文异题，单列自报帮助。已保存为使用帮助的草稿不能改为独立作答。 | 上一批 B1d 定向 10 文件 45 通过，强制 tsc、diff 通过。接入前首测新卷 3 条读到 0。接入后 3 文件 13 通过 175 断言（b1e），重练全对不会改写首次结果。 | B2 以受控条件下的单项观察为基础验证本地算法。B1 端到端验收在 B6 报告接通后完成。 |
| 2026-12-17 / Codex / B2a 已完成 | reading-evidence v1 仅分析英语原创信息判断。自报独立首答、重做、辅助、未知和同文异题分组。开卷离上次提交满 24 小时才计延迟，分同题和新材料。首答至少 3 篇才给 Beta(1,1) 探索性 90% 区间，保留混淆计数、证据引用及输入版本。 | 两文件 4 项 82 断言（b2a）。3/5 首答加 5/5 辅助仍为 3/5，含 24 小时差 1 毫秒、未测、排除、重复和反序验证。非标准化题，不能视为真实等级。 | B2b 做材料隔离的离线对照，不改变正式建议。 |
| 2026-12-17 / Codex / B2b 已完成 | 离线对比同一验证集上的正确率、Beta 平滑和实验性 BKT。每一卷只用至少提前 24 小时完成、不同材料的自报独立首答训练，保留 Brier 分数与校准偏差。 | 3 文件 13 通过 137 断言（b2c），含固定预测、反转后续答案不影响预测、无评估样本返回 null。用隔离 SQLite 模拟三天，延迟旧题与新题各 3，撤销一道题后两个关联结果均退出。未使用真实学员纵向测量，BKT 参数未拟合，未做等级推断。 | B3 介入文件导入、来源修订与离线作答。 |
| 2026-12-17 / Codex / B3a 已完成 | Gateway 接入固定版 csv-parse 6.1.0 及严格 JSON。UTF-8 题库 1 MiB、500 题以内，记录来源授权与文件摘要，预览校验后整批提交。支持单选、填空、多来源、修订和不改历史的离线练习或模拟卷。 | 首测缺导入路由两项失败。复测 2 文件 4 项 122 断言（b3a1），含 CSV 引号换行、非法语种、过大输入、回滚、重放、历史版本、未交卷答案隔离。未联网抓取内容。 | B3b 核验同题冲突和旧版回放，接入正式桌面界面。 |
| 2026-12-17 / Codex / B3b 已完成 | 校验不同有效来源的同题答案冲突，统一最新修订的查询条件。已替换版本的导入回执重放不会覆盖新修订。 | B3a 12 文件 52 通过、514 断言，强制 tsc 与 diff 通过。新增冲突用例首测错误接受为 add，修复后 3 文件 9 通过 165 断言（b3b），提取共用查询后导入两项仍通过。 | B3c 接入题库导航、导入和桌面作答。 |
| 2026-12-17 / Codex / B3c 已完成 | 英日韩侧栏新增题库与测验。题库支持本地文件和粘贴、逐行预览、来源与授权、筛选选题、整卷练习和模拟考试。英语阅读小测支持重做、暂存、保存到学习库和断线回查。 | 首测正式侧栏找不到入口。接入后 bun test 16 文件 61 通过 581 断言、强制 tsc 和 diff 通过（b3c）。模拟 DOM 到 Hono 和 SQLite，含旧预览失效、语种隔离、整卷提交后丢响应再核对。尚需真实文件选择与桌面重开。 | B3d 验证本机文件失败及开卷丢回执重试。 |
| 2026-12-17 / Codex / B3d 已完成 | 使用文件选择事件和真实 UTF-8 字节补测读取错误、JSON 填空和练习开卷重试。同一窗口相同选择丢失回执时复用请求号。 | 首测模拟开卷丢回执后重试得到两份卷，修复后 17 文件 62 通过 582 断言，强制类型与差异通过（b3d）。错误编码无写入。DOM 只覆盖受控文件事件，未证明系统文件窗口。 | B4a 实现大纲版本、按独立材料查缺、冻结出卷和计分，重开后可在我的试卷核对。 |
| 2026-12-17 / Codex / B4a 已完成 | 严格大纲契约和本机覆盖检查。按语言、主技能、题型、可选级别匹配已确认的题目。每个位置使用独立材料，按开卷历史过滤，支持指定复用。冻结标题、来源、版本、分值和评分版本。 | 初测 coverage 404。接通后测试把同材料的两个等价题固定成一个，改为核查材料和预览一致；修正用例的可空类型。bun test 18 文件 64 通过 622 断言、强制 tsc 和 diff 通过（b4a3）。检查了旧预览、缺题、跨用户和 5/7 计分。 | B4b 先固化模型请求与题目审核台账，再为缺口提供受控生成。未开卷只表示本库无开卷记录。 |
| 2026-12-17 / Codex / B4b 已完成 | SQLite v009 增加按学员、语种、动作限制并发的模型请求表与题目版本审核表。模型请求只保存指纹、选择、状态和补题引用。复合外键约束归属。 | 首测缺表和迁移版本 4 项失败。补齐迁移与 Drizzle 后 6 文件 24 通过 178 断言（b4b）。临时 v8 冲突时已插入的试卷保留，修复后重复升级无新增，v1、已发布 v48 和备份回归通过。 | B4c 共享单轮文本生成，验证模型与档位、真实停止、完成信号和资源释放。 |
| 2026-12-17 / Codex / B4c 已完成 | 学习分析复用单轮临时会话。禁用应用工具和 Code Mode，按请求设置模型及档位，校验完成信号与输出上限。取消、超时、审批事件和残缺流弃用输出，依次等待中断和关闭。迟到会话到达即关闭。 | 首测缺模块。受控适配器下 4 文件 18 通过 200 断言，强制类型和差异通过（b4c）。覆盖迟到会话、取消未确认、清理超时和部分回复。未宣称可禁用模型厂商自身全部内建能力。 | B4d 按大纲缺口接入真实运行时能力探测、幂等登记、显式中断与审核。 |
| 2026-12-17 / Codex / B4d 已完成 | 模型只收规范化语种与最多五个空缺位置。确认所选模型和档位、登记指纹、开口前和回写前重查覆盖。重复材料、伪造引用及字段不符整批回滚。模型产物先待审。按用户和语种绑定主动取消、HTTP 断开和退出清理，取消未确认单列。 | 初测无生成接口，首轮类型检查发现驱动 run 返回 void，改查 returning。bun test 7 文件 32 通过 363 断言、强制类型与差异通过（b4d3）。包含生成时库变化、部分输出、重放与先关会话再关适配器。使用受控模型。 | B4e 逐题审核、复盘引用与审计，后续桌面接入。 |
| 2026-12-17 / Codex / B4e 已完成 | 本地待审列表与逐题确认、弃用。状态和审核事件同事务，重复确认不重复计数。题库目录隐藏引用，已交卷复盘可看原文片段。审核中预览过的 AI 题不作为内置独立小测。 | 首测待审接口无响应体可解析。接通后生成和审核集成 2 文件 6 通过 124 断言（b4e），其中跨用户审核、弃用后重批、审批重放、覆盖变化与整卷复盘均通过。审核由学员操作，未证明语义与难度有外部校准。 | B4f 接入大纲编辑、缺口预览、模型选择、取消和逐题审核。 |
| 2026-12-17 / Codex / B4f 已完成 | 正式侧栏新增大纲组卷。按学员和语种保存可编辑要求，核验覆盖清单，显示本次传输内容、数量、运行时、模型和思考深度。补题、核对、取消和逐题审核独立操作。 | 首测无大纲页。完成后类型检查发现持久化初值被收窄为未开卷模式，修正并验证允许复用与切页恢复。受控 DOM 到实际网关、大纲试卷 3/3 及题库回归通过，12 文件 37 通过 391 断言、强制类型和 diff 通过（b4f2）。 | B5 明示的单次学情上下文，B7 独立验收原生 GPT‑6 Luna 和已打包桌面。 |
| 2026-12-17 / Codex / B5a 已完成 | 仅已交卷英语内置小测提供最小化的单轮复盘。预览保存 5 分钟一次性随机凭据及证据指纹，可撤回。发送前后复核当前语种、目标、试卷和证据。模型仅见目标枚举及本项有效分组，输出限制为所引用分组、练法与下一步，不能改分。 | 首测路由未接入。接通后 bun test 10 文件 42 通过 481 断言、强制类型及 diff 通过（b5a）。已测过期、替换、跨用户、探测中切语种、生成中换目标、迟到、撤回与虚构复测依据，未上传原答或个人标识。受控模型。 | B5b 增加最近一次生成建议前后同题与新材料对照，保留样本分母和时间条件，不作因果判断。 |
| 2026-12-17 / Codex / B5b 已完成 | 最近一次已完成的阅读建议作为时间锚点。分别对比生成前交卷与生成 24 小时后开卷的自报独立首答和重做，同时保留距上次练习 24 小时的复测统计，二者时间口径不同。 | 首测缺 comparison 字段。补齐算法和网关后 3 文件 12 通过 176 断言（b5b）。临时库调整时间验证 2 小时重做不计、24 小时重做计入、49 小时新题及 52 小时辅助作答分开。未测建议采纳或因果效果。 | B5c 在交卷后接入逐字段授权预览，关闭与切轨释放。 |
| 2026-12-17 / Codex / B5c 已完成 | 交卷后由学员打开复盘摘要，可查看实际字段、选择模型及档位、关闭预览、仅本次同意、停止并弃用建议。结果不持久化在 Web，切用户、语种、目标或题目状态时原会话失效。 | 首测找不到预览入口。补齐后受控 UI 核对两次请求是独立会话，未确认前零发送，切日语依次 stop 和 close，回英语不自动发，所发字段与预览一致。16 文件 59 通过 534 断言、强制 tsc 与 diff 通过（b5c）。 | B6a 建立证据争议与恢复、原题追溯；真实模型仍待 B7。 |
| 2026-12-17 / Codex / B6a 已完成 | 已交卷的原题可按版本暂停统计或恢复。验证学员、语种、试卷、题号与版本，状态与事件同事务。历史目标包含本地试卷和题号，排除影响该版本的所有复测与画像，原答、原分与活动不变。 | 首测试卷历史缺少定位且未支持暂停。修复后联调 5 文件 12 通过 208 断言（b6a）。6 条变 4 条，首答不足 3 后撤下区间，恢复后输入摘要和原始答卷逐项相同。注入审核写失败全回滚；与现行题源答案冲突时禁止恢复。 | B6b 工作台展示分组、时间条件、原题、调整反馈和复测。 |
| 2026-12-17 / Codex / B6b 已完成 | 我的学情增加小测报告和分语种作答依据。展示首答、同题、帮助、未知、跨日统计与样本限制。原卷可直接暂停和恢复，重新核对后才刷新结论。常规练习指标与小测分开。 | 首测没有报告入口。接通后通过正式侧栏定位原题、暂停、恢复、换材料复测和切换语种，20 文件 64 通过 600 断言、强制 tsc 和 diff 通过（b6b）。跨日时间使用受控记录，未观察真人学习成效。 | B6c 离线切换学员、过期报告保护与答卷重启回放，随后进入 B7。 |
| 2026-12-17 / Codex / B6c、B1 已完成 | 补齐主动离线的双学员 UI 与临时文件库恢复。保存导入卷填空草稿、内置小测和争议，热备份到中文名数据库。重新打开原库和仅备份文件，核对投影、原答和当日活动后继续答题。 | 首轮恢复用例误查 daily_task_progress，按实际 study_activity_logs 修正。2 文件 2 通过 23 断言（b6c2），备份 integrity_check、foreign_key_check 与原卷重放通过。断网仍可答题，跨用户无泄漏，重新读取失败隐藏旧报告。 | B7 全量门禁、真实模型、Linux 安装复测。独立学习成效和难度效度无实证，继续保留样本限制。 |
| 2026-12-17 / Codex / B7a 第一轮待复验 | 增加可选 native-luna-assessment 实测，使用临时工作区、内存库、合成学员和当前 ChatGPT 登录。codex CLI 0.178.0，@yitom/acp-client 0.4.9 内置 codex-native，gpt-6-luna low。 | 首轮真实生成 10934 ms、重放 1 ms、建议 5721 ms，人工核对待审题 9 点班车与原文及答案 B 一致。重放授权断言处脚本漏取 request，ReferenceError，整项未通过（b7-live-assessment）。未将待审题自动批准。 | 已修正测试，执行 b7r1 顺序门禁后复验真实请求和真实停止。 |
| 2026-12-17 / Codex / B7a 实测通过 | 原生补题与基于学情的单次复盘，在临时目录、内存库、合成材料运行。 | b7-live-assessment2 1 通过、1 单独选择、11 断言。真实补题 15081 ms、重放 1 ms、复盘 6056 ms。人工核对步行题原文、引文和 A 一致。未审仍缺 1 题，复盘授权不可重用，普通对话记录 0。 | 单例验证未代表质量标定。独立验证流式取消。 |
| 2026-12-17 / Codex / B7b 门禁修复 | G5 将根目录和嵌套 __tests__ 按路径段识别，生产约束不变并加边界用例。更新任务语言样本、断言真实语言过滤，听力走真实活动路由，成功后再观察。 | b7r1 专项 235 通过、8 跳过，强制类型通过。全仓 1848 通过、20 跳过、4 失败，定位到两条测试夹具误判、一条旧样本缺语种及一条重复路由。b7-repair2 对应 3 文件 9 通过、81 断言。 | 重跑全仓与构建，继续编译产物验证。 |
| 2026-12-17 / Codex / B7c 已完成 | 中断原生 Luna 的真实补题流，观察首段文本后的业务停止回执。 | b7-live-assessment-cancel 1 通过、1 单独选择、5 断言。收到 2 段增量，发出停止至收尾 86 ms，回执 cancelled，原请求 E_TEXT_CANCELLED，待审题 0、试卷 0。 | 这是一次真实流式停止数据，不代表所有网络条件。继续验证普通会话取消及交付产物。 |
| 2026-12-17 / Codex / B7d 已完成 | 补测普通助教首次增量后的真实中断和释放。 | b7-live-ordinary-cancel 单选 1 通过、其余 5 未选，6 断言。1 段增量、1 次终态，47 ms 收到 agent.turn.completed，状态 INTERRUPTED，通道已释放。 | 继续隔离 Linux 桌面旧库升级与新包答题。 |
| 2026-12-17 / Codex / B7e 升级前样本已保存 | 旧候选 0.2.1 安装在 b7-old-root，在无网络的隔离主目录 b7-work 下通过实际 Tauri 窗口选择英语中级，完成英语阅读 3/3，正常关闭应用。 | 数据库迁移停在 7，阅读尝试 1、卡片 4、活动 3 题及 1 篇。独立副本 b7-v007.db 摘要一致。旧版自带样例保留用于迁移核对。 | 隔离 dpkg 借用主机 GTK、WebKit，尚未验证干净系统。后续同目录启动新候选并对比旧数据。 |
| 2026-12-17 / Codex / B7f 全仓初验通过 | 顺序复跑 b7r2。编译后 smoke 增加未答保密、交卷重放、画像和在线备份检查。 | 专项 60 文件 244 通过、8 跳过。强制 tsc、diff、全仓 357 文件 1853 通过、20 跳过、11525 断言、105.87 秒。Web 构建主包 2744.11 kB，保留大分块提醒，冻结安装 763 无变更，SDK 扫描 clean。脚本独立类型检查通过，旧二进制负对照在 papers HTTP 404 正确失败。 | 先补损坏证据拒绝与草稿冲突，再在新二进制跑正对照和复验全仓。 |
| 2026-12-17 / Codex / B7g 已完成 | 统一 paper-snapshot 读卷、写草稿、评分、复盘、复测、争议与画像核验。核对来源键、题序、语种、版本、题量、评分规则与每题结果。按卷和题两次批量查询，避免逐题重复展开整份提交。 | 先用 b7-integrity-red 复现 10 个异常，包括整卷题目消失、成绩翻转、来源变化、非法选项、待审题、草稿损坏。修复后 9 文件 31 通过、520 断言，强制类型检查通过。受损卷停止统计、回执不覆盖，另一学员可正常读取。 | 继续处理本机草稿与学习库冲突，最终全仓复验。 |
| 2026-12-17 / Codex / B7h 已完成 | 作答时按学员、语种和试卷保留本机草稿。若学习库有更新，展示逐题及作答条件差异，需明确采用原稿或保留本机答案。已交卷仅可核对或移除暂存，相同回执清理暂存。 | b7-draft-red 先复现重新打开后旧草稿不可见。修复后多窗口、离线切换、真实 Hono 作答三个界面回归通过。核对新版本没有重复写入，保留用了帮助，强制 tsc 通过。 | 启动首个整合 Beta 的本机候选构建。 |
| 2026-12-17 / Codex / B7i 已完成 | 新增 docs/user-guide/examples 下 en.csv、ja.json 和 ko.csv，每种语言各含一条阅读单选和一条填空，样例使用有明确答案的原创文字。 | b7-sample-red 先确认找不到文件时失败。b7-sample-green 3/3 语言通过、25 断言。逐份预览、幂等导入、按大纲加权组卷、遮蔽答案、交卷得分 3/3、未开卷额度扣减和历史分组均通过。 | 准备把同一英语 CSV 从真实桌面选择并按大纲演练。 |
| 2026-12-17 / Codex / B7j 已完成 | 本机打包 0.2.1 Linux amd64 unsigned deb 116.61 MiB，关闭 updater 制品输出，隔离 root 中在旧 0.2.1 上重装。app 与独立目录运行同一网关二进制。 | b7-deb 成功，SHA256 1b00f1bdcf646f83abe949833765562cd1bd55879f3c020452a233d016da006d。b7-standalone-smoke 无 node_modules 验证及项目 smoke 均通过，25 工具，交卷、WAL 在线备份、外键检查、优雅退出正常。cargo test --locked 11 通过。 | 本机隔离进程，未构建签名产物。继续迁移与窗口检查。 |
| 2026-12-17 / Codex / B7k 已完成 | 新 Tauri 包沿用旧候选在隔离环境创建的工作目录。 | 通过窗口恢复上次学员。版本 1 至 9 连续，integrity_check ok、foreign_key_check 空。对照升级前 7 的副本，学习库非空业务表逐行核对，阅读 1、活动 1、卡片 4 保持一致，仅档案和分语种档案 updated_at 变化。 | 同版重装，仅使用合成数据，借用本机 GTK/WebKit。继续验证保存草稿、重启与报告。 |
| 2026-12-17 / Codex / B7l 安装窗口第一轮 | 新包英语小测，第一题明确保存，第二题只在本机暂存后关闭程序。重开续答，完成第三题，双击交卷，查看学情并从错题依据回原卷。 | 重启后见已答 2/3，库内仍 1 题草稿，提交 A/C/B 得 2/3，活动总量从 3 增至 6，模型请求 0。第 2 题点击可定位，暂停统计后独立首答 2/2、估计消失，原卷保留。 | 发现未被抽到的判断类别显示误判 0 次，题号未区分对错。补充按类别的分母和未观测状态。 |
| 2026-12-17 / Codex / B7m 已完成 | 安装版从争议题恢复统计，GTK 选择 en.csv，查看未提交的导入预览，确认后创建阅读细节大纲，键盘设置题型、分值，按大纲完成并复盘。 | 恢复前后活动 6 未变，复原记录 1。预览库内 0 题，确认后 2 题。单选 1 分、填空 2 分，未开卷材料 2/2，A 和 In the shed 得 3/3。assisted 已入库，累计 8 题，模型请求 0。 | 实际 WebKit 的受控文件框在读取后显示 no file selected，需显式显示已载入文件名。继续窄窗口和暗色检查。 |
| 2026-12-17 / Codex / B7n 安装窄窗检查 | 实测 840×620 和 730×570 暗色界面，重新检查排除已开卷材料的大纲。 | 已用题后显示 0/2，单选和填空各缺 1。断网且无本机运行时可选，准备补题未发起请求，生成禁用，待审 0，原试卷仍 2。两个 Tauri 进程都退出 0。 | 运行时不可用的提示易被误读成改选模型即可。需区分空目录、查询失败和已保存选择失效。 |
| 2026-12-17 / Codex / B7o 已完成 | reading-evidence 1.1.0 按原文支持、反驳、未提及拆分独立首答，混淆次数缺少分母时为 null。报告与助教预览同一组件，发送前核对总数与正确数。首次完整题池保留 B 和 C 两种判断，第三项及顺序可变，不改旧卷。 | b7-breakdown-red 首次 6 失败，修复后 7 文件 19 通过、255 断言，强制 tsc 通过。8 名合成学员各 6 轮恰好覆盖 18 份材料，三类各 6，重做、帮助和争议题不扩大分母。 | 先处理安装版文件名、题号与模型提示，再用原生实测新版上下文和旧卷迁移。 |
| 2026-12-17 / Codex / B7p 已完成 | 导入复用已有 Button 和 Input，展示文件名与内容修改提示。复盘题号用勾和叉及读屏说明，明确显示本答与参考答案。运行时目录校验 HTTP 和选项形状，区分无可用、查询失败、配置失效及离线。 | b7-ui-red 三项先失败。修正后 b7-ui-green2 文件、复盘、无模型后刷新共 3 组 DOM 通过，刷新不触发生成。 | 复验完整门禁、真实模型与安装版。 |
| 2026-12-17 / Codex / B7q 已完成 | 集中复测分项学情、作答回执、文件选择与模型选项，给随包网关脚本增加显式选择的原生补题和复盘验证。 | b7r3 专项 261 通过、8 跳过，强制类型检查及独立脚本类型检查通过。全量 1,870 通过、20 跳过、0 失败，前端构建、冻结安装、vendor 扫描通过。 | 重新打包，用临时档案实测原生模型 HTTP 路径和升级后桌面显示。 |
| 2026-12-17 / Codex / B7r 已完成 | 新建用户指南 assessment.md，串起三语样例、草稿确认、独立首答统计、争议、按纲组卷和一次性复盘。更新备份清单和换机检查。 | 九份相关文档共 163 个相对路径均存在，git diff --check 通过。 | 对照最新安装包核实页面提示，补齐架构、画像和运行手册。 |
| 2026-12-17 / Codex / B7s 已完成 · 首次 400 待定位 | b7-refresh 同版本重建 Linux deb，核对包内网关与编译结果一致。在无 node_modules 的独立目录使用临时合成库、已有登录和真实 HTTP 测试原生 gpt-6-luna low。 | b7-sidecar-live 首次 generate 在 10,647 ms 返回 400，旧断言没有记录拒收原因。补记业务错误码及受限校验文案，b7-sidecar-live2 补题 15,368 ms、同请求回放 3 ms、复盘 5,421 ms，备份核对两笔完成回执及 1 道待审填空，未直接组卷，网关退出 0。 | 保留首次未归因失败，继续核对拒收边界、旧档案和恢复。 |
| 2026-12-17 / Codex / B7t 已完成 | 同版隔离重装后打开上轮真实 WebKitGTK 测验档案，复核老题的分项统计和文件选择。 | 显示支持 1/1、反驳 1/2、未提及暂无独立首答，反驳误判成未提及 1 次。点错题返回第 2 题，原答 C、参考 B、解析齐全。通过 GTK 再选 en.csv 显示正确文件名，预览重复 2、可写入 0、提交禁用，未新增题。 | 用真实设置页备份及新档案恢复核对保存边界。 |
| 2026-12-17 / Codex / B7u 已完成 | 从桌面「应用与数据」原生保存对话框导出 b7-transfer.db，只复制这个文件至空 HOME。 | 原库与备份 91 表逐行一致，完整性和外键通过。原测试驱动在保存对话框关闭后返回 1，未取得该驱动最后的退出回执。新档案启动后仅两个档案表的 updated_at 更新，8 个版本、8 个来源、8 个卷内题位、3 卷、2 条争议处理、4 张闪卡和活动记录均保留。打开草稿恢复已存 A，不含本机后改 B，已交大纲卷仍为 3/3。恢复端正常关闭，桌面与虚拟屏均退出 0。 | 在设置页提示备份范围，复测保存和退出。改进填空多答案复盘及补题校验。 |
| 2026-12-17 / Codex / B7v 已完成 | 设置页提示先把试卷草稿保存到库。已交填空题从冻结版本附带其他可接受答案，复盘列明，草稿和未交卷 DTO 仍不含答案。 | settings-states 与 assessment-file 新断言先红，补充后连同导入、完整作答回归 5 通过。验证使用第二种写法及大小写变体得分，交卷前两个答案均不可见。 | 细化模型响应失败定位和大纲待审题匹配。 |
| 2026-12-17 / Codex / B7w 已完成 | 将缺口清单和考点、题型、级别匹配下沉到 learning。授权预览、待审拦截与实际请求按同一批最多 5 个位置核对。补题对 JSON、字段、题量、单空标记和选项数给出分开的校验提示，不回显模型原文。 | 三条新增断言先红。复测大纲、审核、生成和正式界面共 11 项、206 个断言通过。其他题型和不匹配级别可补，同类待审仍拦截。坏数据或已登记请求不会自动重发。 | 继续边界与类型检查，用新构建核实真实补题。 |
| 2026-12-17 / Codex / B7x 已完成 | practice-history 1.1.0 使用冻结题目来源、考点、题型和标注级别分开汇总。新旧材料按原始开卷顺序判定，独立新材料、独立旧材料、用了帮助及条件未确认分别显示。校验分组总量，旧记录缺字段不推定。 | 七条新增回归先红，改动后 9 文件 25 项、371 断言通过。三语导入、待审转正、同材料新题、判分版本、翻页、恢复和隔离均验证。B7w 的模块边界、学习包入口、全仓与脚本类型检查也通过。 | 执行 b7r4 完整门禁，检查外部题库材料与内置小测重合时的曝光处理。 |
| 2026-12-17 / Codex / B7y 已完成 | 同步架构、运行时、学习者模型、立项方案和用户指南，说明迁移、判分和原答归属、各类算法的适用条件、一次性授权、复测限制及恢复路径。 | 九份文档 194 个相对路径校验通过。原生调用与常规门禁分开写明，旧版接口片段标注早期示例。 | 核实新库冷启动和跨来源材料曝光，补充工程手册复核步骤。 |
| 2026-12-17 / Codex / B7z 已完成 | 修正文件来源与内置小测同文时的新材料归属，比较标准化材料摘要与首次导入时间。开卷前排除，作答中按熟悉材料统计，交卷后导入不改分。冻结试卷校验也复用位置匹配逻辑。 | b7r4 全仓 1,873 通过、20 跳过，类型、构建、冻结安装和扫描通过。新增同文回归先红（新材料预期 17 实得 18），修复后 24 项、379 断言通过，覆盖换账号、整卷复测、原卷回放及争议。 | 核实真实打包网关 HTTP 失败、重建安装包并重跑完整门禁。 |
| 2026-12-17 / Codex / B7aa 已完成 | 失败的随包验证先发 shutdown 并等待，超时才强制回收。真实调用异常仅打印错误码、校验提示和回执状态。核对 b7-verifydeb 的备份、复盘、分组及关闭。 | 旧包 404 断言失败，收到 stdin 后进程退出 0。新包 b7-sidecar-live3 补题 10,291 ms，重放 3 ms，复盘 7,761 ms，快照和正常退出通过。真实模型把短文又粘进了题干，仍为待审。设置页再次保存 one.db，页面确认成功，91 张表一致，旧卷多种写法和独立/帮助分组显示正确，桌面与 Xvfb 退出均为 0。 | 防止模型提交重复整篇材料的题干。用隔离桌面实测原生运行时选项及回合。 |
| 2026-12-17 / Codex / B7ab 已完成 | 按真实返回的结构新增脱敏样例，补题提示明确原文、题干分栏。归一化后题干包含整段原文时整批拒收，不自动删改模型内容。填空标记兼容全角下划线。 | b7-dup-red 出现 200 而预期 400，修复后 9 项、172 断言通过，未入待审、不回显文本、不自动重发。 | 重新打包验证桌面原生模型。 |
| 2026-12-17 / Codex / B7ac 已完成 | b7-interactive 隔离安装，无开发依赖，临时 HOME 只读使用现有登录。通过 Tauri 原生窗口选择 ChatGPT 的 GPT-6-Luna 和 low，从大纲缺口发起补题，处理中点击停止。 | 真实回执 questions / codex-native / gpt-6-luna / low / cancelled，开始至取消完成 6,958 ms（含人工操作时间）。待审 0，原 8 个版本和 3 份试卷未动。发现主动取消同时显示两处红色提示。 | 核对显式重开、人工审核、开卷和复盘，收敛重复取消提示。 |
| 2026-12-17 / Codex / B7ad 已完成 | 隔离 Tauri 桌面手动重启补题。核验 B1 英语阅读题原文、四个选项、原文引用与中文解析后确认可用，按大纲开卷并交卷。 | 原生 Luna 回执 5,432 ms，待审时覆盖 0/1，确认后 1/1，开卷不露评分与解析。模拟已看过答案的场景，选「用了帮助」，提交 A 得 1/1。库内新增一次 approve、1 份独立卷，今日作答 8→9。 | 打开已交英语阅读卷独立预览学情，用原生运行时复盘。 |
| 2026-12-17 / Codex / B7ae 已完成 | 原生窗口回到已交小测，核对 2/3、分项及误判，选择 GPT-6-Luna low 后点击仅本次发送。 | 原生 coach 完成用时 4,105 ms，建议引用本次交卷和自报独立首答，提示用原文核对反驳与未提及。作答仍为 9，coach 的 result_json 为空，建议前独立新材料 2/3，建议后暂无记录。桌面、Xvfb 退出 0，运行请求 0，完整性与外键通过。 | 真实窗口发现复测按钮回到试卷列表，比较时间受系统区域设置影响，校准建议后开卷时间并复测。 |
| 2026-12-17 / Codex / B7af 已完成 | 复盘后直达「我的学情」。下次换材料建议取最近有效交卷和最近一次建议两个 24 小时窗口的较晚时刻，标明建议对照开卷时间，分钟向上取整并到时重读。确认取消改为中性状态，任务错误在原处展示。 | 三项红测分别复现跳错页面、窗口过早和取消显示错误，修复后 6 文件 18 项 / 231 断言通过，等待和未确认状态仍保留。 | 复核学情入参、练习反馈和原生端最终包，未签名，未发布。 |
| 2026-12-17 / Codex / B7ag 已完成 | 原有学情分析的显式模型刷新也登记到网关关闭管理。已取消的请求不读取缓存，模型超时、停止未确认和关闭失败原样返回，普通模型故障保留带来源的规则建议。 | 先复现取消仍命中缓存、关机不等待分析。修复后分析、回合、出题和关机 30 项 / 255 断言通过，失败关闭会使关机报告失败。首次全仓类型检查发现复测轮询的泛型推断错误，明确 ReadingProfile 后强制重建通过。 | 补足无模型时的具体练习方法和考点可读性，再走完整门禁。 |
| 2026-12-17 / Codex / B7ah 已完成 | 区分反驳与未提及的独立首答出现实际混淆时，学情页提供本机对比例句，展开依据不写成绩，排除对应证据后撤掉。题库、覆盖、复盘增加考点中文名、AI 短题号与搜索，标明一次性建议正文的保存范围。 | 先补 3 项失败交互，6 个隔离 DOM 套件随后通过。验证例句不改变画像，争议暂停与恢复同步，未开卷不显示答案，原考点编号和自定义题号保留。 | 检查大批量导入与学习历史边界，整理复跑手册。 |
| 2026-12-17 / Codex / B7ai 已完成 | 新增极限导入与完整作答回放。来源名、原题号和来源网址在预览时排除控制字符和破损 Unicode，保留正常的多语种和补充平面字符。 | 首次样例把填充全放在一行触发单行限制，修正为合法的均匀材料后，恰好 1 MiB / 500 行导入、重复提交、十套各 50 题计 5,000 分、500 条去重记录、最后一页与完整性检查通过。红测确认异常来源通过预览，修复后 6 文件 21 项 / 321 断言通过。 | 执行最终门禁并在独立源码树验证依赖和交付。 |
| 2026-12-17 / Codex / B7aj 已完成 | 使用指南补充本机对比例句、同文导入判定与复盘后的两个时间窗口，学习模型和运行时更新错误语义。工程手册记录 Linux 复核、原生探针的单次授权范围、单文件恢复与安装边界。 | 9 份文档 199 个本地链接无缺失，git diff --check 通过。手册未把受控用例写成签名升级或人群效果验收。 | 全量回归运行中，另用临时索引构建干净源树核对未跟踪文件和冻结依赖。 |
| 2026-12-17 / Codex / B7ak 已完成 | 以 b26514ea7f03 为基线，用临时索引制作本地补丁，在独立浅克隆执行 git apply --check / --index。仓库原暂存区未变。 | 源码树 8482bcc9d543 对齐，1,529 个文件，含接手前候选工作区改动及新增文件。完整暂存差异无空白错误，全新 bun install --frozen-lockfile 安装 728 个包，未改锁文件，首次 PDF 组件准备与加载成功。 | 在干净副本运行 Linux CI 各步骤，源码树标识对应此条之前，不含后续验收记录。 |
| 2026-12-17 / Codex / B7al 已完成 | 按工程手册顺序跑全仓回归和构建。 | b7r5 专项 275 通过 / 8 跳过 / 0 失败，66 文件 1,998 断言。强制类型检查与差异检查通过。全量 362 文件 1,878 通过 / 20 跳过 / 0 失败，11,865 断言。Web 构建、冻结依赖复查与厂商扫描通过，仍有大于 500 kB 的分块提示。 | 排查可独立执行的跳过项，继续干净构建和安装态验证。 |
| 2026-12-17 / Codex / B7am 已完成 | 逐项核对默认跳过。独立执行 4 条窗口 DOM 用例，真实抓取公开英文、日文、韩文 RSS，读取原生音频能力并切换回来。 | 窗口 4 项 17 断言，RSS 与阅读 12 项 83 断言通过，NHK 只恢复摘要，试题 2/3。能力声明 Luna 不支持、Astra 支持、切回 Luna 不支持，0 提示，1 项 4 断言通过。 | 继续原生 Luna 端点恢复、桌面交互和干净包复核。语音专用用例指定其他模型，未自动切换发送。 |
| 2026-12-17 / Codex / B7an 已完成 | 在一次性 HOME 内实测 gpt-6-luna 随机回执和更换端点后严格恢复同一原生会话。 | 首次隔离只挂主程序，缺少 CLI 同目录的 code-mode host，未收到工具调用，测试失败。改为只读挂完整官方发行目录，保留默认运行权限，首轮 10,101 ms、恢复 7,149 ms，回执均相符，两个 DELETE 200，2 项通过。Linux 嵌套隔离还提示 user namespace 不可用，本次未使用 shell 工具。 | 以只读完整发行目录验证教材和桌面停靠，CLI 安装指引需提示保留配套程序。 |
| 2026-12-17 / Codex / B7ao 已完成 | 独立源码树在本机按 ci.yml 跑 Linux 全流程，冻结安装、两组类型检查、扫描、测试、Web 和 sidecar 构建、临时移走 node_modules 的冒烟、锁定 Rust 测试。Tauri Release 重建及隔离根同版本重装。 | 干净目录 1,878 通过 / 20 跳过 / 0 失败，11,865 断言。Rust 11 通过。构建未改跟踪源文件。网关两种无开发依赖启动方式均返回 25 工具、交卷及备份通过、退出 0。未签名 Linux amd64 0.2.1 deb 116.60 MiB，SHA256 ea9a6ae5cf0c0eeaf110009bbb20d29ce881f8d75ac3d7bae813b43dab74a007，安装后二进制与构建输出逐字节相同。 | 属于本地复跑。隔离 dpkg 根借用宿主 GTK、WebKit，非独立系统安装；继续复核真实会话、桌面引导和复测对照。 |
| 2026-12-17 / Codex / B7ap 已完成 | 在最终网关二进制和安装版中复核。合成缺口经真实 GPT‑6 Luna 生成一题含两个可接受答案的 B1 填空，再取授权学习建议。隔离桌面从原卷点击「查看下次复测建议」进入学情，展开本机对比例句。 | 编译包填空 9,796 ms，回放 2 ms，复盘 7,035 ms，均 HTTP 200，待审和备份核对通过且正常退出。本机原卷首答 2/3，平滑估计 60%，90% 区间 25%–90%。01:59:40 的建议提示次日 02:00 再开卷，未产生额外请求或试卷。 | 实测安装版普通助教中断、返回和迟到消息。 |
| 2026-12-17 / Codex / B7aq 待修复 | 在完整 CLI、临时 HOME 和隔离安装版测试阅读并排助教。选择 GPT‑6 Luna / Low 后请求长回复，按停止，下一轮要求短翻译。随后发出英语请求后切到日语，再切回英语。 | 已见「本轮已中断」且下一轮无前文续写。日语页只显示日语导师，原英文试题选项 B 保留。复现折叠再打开丢失滚动位置、切回英语后约 15 秒仍显示「正在恢复上次会话」。CLI 的迟到 DELETE 还出现一次 404，待核对时限。进程退出 0。 | 补阅读布局滚动、切换作用域与历史覆盖红测，修复后再次走安装态。 |
| 2026-12-17 / Codex / B7ar 已完成 | 阅读工作台按当前学员、来源、语种和篇目，分别记住当前单双栏滚动位置。复用容器布局，无第二份答题组件。首次在题区打开停靠面板时跟住题目，换篇时断开监听。 | 受控 WebKit 回退场景先复现期望 76 实为 68。新增题区首次跟随、两个布局往返、切轨销毁，阅读与布局 3 项 25 断言通过。 | 安装态再次量取题目位置，修复已缓存历史在切轨时被恢复占位覆盖。 |
| 2026-12-17 / Codex / B7as 已完成 | 单独运行默认跳过的日语新闻、教材追问，用隔离 HOME 中的 ChatGPT Native GPT‑6 Luna low，内容为原创合成材料。 | 两项均通过，10 个断言。新闻 9.39 秒，教材 4.54 秒，均携带指定原文证据，后续追问或变式题匹配。未做人工教学质量评分。 | 继续复核词汇、章节入库与中断后会话恢复。 |
| 2026-12-17 / Codex / B7at 已完成 | 在隔离 HOME 与合成词库运行 GPT‑6 Luna low 词汇释义任务。 | 13.58 秒，7 个断言通过，只有目标词 learning_version 递增一次，原有卡片不变。 | 继续测章节的多工具写入和重复请求。 |
| 2026-12-17 / Codex / B7au 已完成 | 在一次性原创教材库中执行 GPT‑6 Luna low 章节解析，复核语法、词汇、练习三类写入、撤销工具入口及同章重试。 | 真实请求 14.56 秒，14 断言通过。复用已完成记录，工具列表只发现一次，关闭 DELETE 200，旧端点已失效。 | 复核跨连接会话恢复和工具权限切换。 |
| 2026-12-17 / Codex / B7av 已完成 | 自由导师按用户、语种、运行时和主动选会话重建状态。仅在进入会话时回放本地记录，首轮收到 ID、刷新查询和重新展开不覆写聊天。读取错误显示重试，空记录单列。 | 原版先复现 2 个失败（中断被覆盖、未连接不显示本地历史）。新实现子进程 12 项 173 断言和强制类型检查通过，含英日英切换、502、损坏内容、空记录。 | 安装版待复核。另发现旧版 ACP 工具探针发送过期的 word 字段，首次 MCP 调用未到处理器，下一项修复。 |
| 2026-12-17 / Codex / B7aw 已完成 | 删除独立的旧 MCP 测试桥，手动探针复用 AcpAdapterPool、SessionToolBridge 和应用注册的词典、到期卡片。传参跟随 schema 校验，必须收到成功执行记录。 | 首测 dictionary.lookup 使用旧 word 字段未进入处理器。改用 query 后，GPT‑6 Luna low 真机两回合 14.23 秒，连同离线契约 16 断言全部通过，原线程、新端点、关闭撤权均验证。 | 检查已撤销端点收到迟到 DELETE 的处理窗口。 |
| 2026-12-17 / Codex / B7ax 已完成 | 已关闭的本地 MCP 端点仅保留至多 64 个联合摘要，匹配 DELETE 回执的上限从 30 秒延至 120 秒。文档补充官方 CLI 需整目录安装。 | 参考安装日志中约 67 秒后的 DELETE 404，受控时钟复现原窗口过期。修复后 7 通过 1 手动跳过，52 断言。不同端点、错误会话、读取及满 120 秒均拒绝。日志未记录原撤销时刻，不能确定历史 404 的唯一原因。 | 复跑全量门禁，重建安装包观察真实客户端退出。 |
| 2026-12-17 / Codex / B7ay 待验证 | 会话读取上限 15 秒，切换后中止旧查询。补充读取中主动新建会话且旧请求迟到的用例。 | 直接运行子进程 12 项 178 断言通过。首轮专项 284 通过、9 手动跳过，随后强制类型检查拦下探针的两处语种常量被推断为任意字符串。已收窄测试输入，不改变模型参数。 | 从专项起重跑完整门禁。 |
| 2026-12-17 / Codex / B7az 已完成 | 在 UI2 滚动及导师恢复、旧 MCP 探针替换与迟到回执调整后复跑工程门禁。 | 专项 70 文件 284 过、9 跳、2052 断言，强制类型和差异检查通过。全仓 362 文件 1880 过、20 跳、0 败、11873 断言。Web 构建、冻结安装、厂商 SDK 扫描通过，仍有大块资源提示。 | 安装态继续复核输入法、快捷键、无运行时及 UI2。 |
| 2026-12-17 / Codex / B7ba 待修复 | 首次在无外网 Linux 隔离根启动系统 IBus 与拼音，配置服务没启动，修正测试环境后用 X11 按键驱动已安装 0.2.1。 | Ctrl+K 拼音「阅读」筛选正确，组合中回车只上屏 ceshi，正式回车进入阅读。导师中拼音「你好」保留在输入框。关闭导师后 Alt+4、Alt+7、Ctrl+K 均失效，跳到首页未恢复。无 CLI 时还显示「助手就绪」。 | 回归隐藏浮层的快捷键拦截和错误的就绪文案，重装复核。 |
| 2026-12-17 / Codex / B7bb 已完成 | 仅对指令快捷键检查当前交互层，忽略已关闭导师及其后代列表，保留可见对话框、编辑框、菜单和输入法的拦截。 | 新增关闭导师后 Alt+3 的断言先失败，修复后 learning-commands 直接子进程 29 个断言均通过，同时验证第二个可见弹窗仍拦截 Ctrl+K。 | 安装版用 IBus 再做一次关闭后跳转。 |
| 2026-12-17 / Codex / B7bc 已完成 | 导师改按当前语种选定的运行时展示配置和能力，本机连接、运行时配置、回合结果独立显示。未确认的模型保留名称，当前窗口会话自管用量。失败回执优先于来源字段。 | 实测问题新红测 2 项，修复后导师子测 13 过 188 断言，6 文件组合回归 16 过 78 断言，强制类型通过。 | 重建 Release deb，验证无 CLI、开关助教后拼音和快捷键，并重试有 CLI 的真机回合。 |
| 2026-12-17 / Codex / B7bd 已完成 | 重建 0.2.1 Linux deb（f6e978ceb75d…）隔离覆盖安装，复用宿主 GTK/WebKit。在无网、无 CLI 的独立 D-Bus 中使用 IBus libpinyin。 | 界面正确区分「本机已连接」「未检测到配置」。导师输入「你好」不会发送，编辑区 Alt+4 不跳转。关闭后 Alt+4 到写作，Ctrl+K 拼音「阅读」可搜索，Alt+7 到学情。796×542 方向上键回绕末项，底部可见，正常退出 0。 | 仅验证 Linux 虚拟 X11 和系统 IBus，真实桌面快捷键占用、其他平台仍待验；继续正常模型场景。 |
| 2026-12-17 / Codex / B7be 已完成 | 安装版接临时 HOME 与完整 CLI。英语 GPT‑6 Luna 请求长回复，3.5 秒后手动停，翻译下一轮期间折叠再展开，第三轮请求中切日语，再切回英语。 | 「本轮已中断」保留，第二轮回答「减少噪音」。题区折叠前后对齐误差最小为 0 行，B 所在行完全一致。切日语无英语内容，无设备时明确提示，切回英语仅恢复已完成短对话，原选项仍为 B，无卡住或迟到串入。观察 80 秒以上未见新 DELETE 404，进程和网关正常退出。 | UI2 完成 Linux 隔离安装验证。切语种重开篇目从文首开始，已答位置在同篇折叠时保留。UI3 继续做提交前选择模型、重试归属和写作回执。 |
| 2026-12-17 / Codex / B7bf 已完成 | 写作核对使用独立的 /grade-subjective/receipt 路径，校验原请求、学员和作答指纹。查无结果明确返回 absent，已批未入错题本可只修复本机事务。提交路径不再隐式选列表首项。 | 初测未选模型仍调用 1 次，混用提交入口核对会产生新评分。分离后 adaptive-and-subjective-http 4 项 43 断言通过，覆盖不存在、错模型、缺提交号、重开、并发和错题事务失败。 | 在写作两处入口复用题库模型选择，冻结本次参数并实测旧草稿。 |
| 2026-12-17 / Codex / B7bg 已完成 | 题库与写作复用 TaskModelPicker。写作明确展示本次模型、思考深度、发送范围。提交前保存请求号和参数。仅核对走本地域名下的独立回执路径。重试沿用原参数，旧草稿须先核对，明确查无时才允许重选并提交。 | 先复现写作无选择入口。修复后直接子进程 50 断言通过，含提交后换偏好重开、原模型重试和旧草稿只查不发。关联 6 文件 9 项 48 断言及强制类型检查通过。 | 补确认前存储失败、缺模型保护，安装版实测原生批改。 |
| 2026-12-17 / Codex / B7bh 已完成 | 写作在原始提交号未成功保存时撤回内存中的未发送状态，保留正文和原操作。模型为空时需主动选择，批改请求拒绝未知参数。 | 注入本机存储配额耗尽，原实现未发请求却误报「结果未确认」。修正后直接子测 58 断言通过，覆盖无选项时禁用、存储失败零追加请求、正文保留和原位重试。 | 在安装包中选择 GPT‑6 Luna low 批改合成答案，检查数据库回执。 |
| 2026-12-17 / Codex / B7bi 已完成 | 将 B7bh 候选打包为 Linux 0.2.1 测试包（66e4947ed09c…），使用隔离新用户在写作工作室真实选 ChatGPT GPT-6-Luna / low，输入英语虚拟语气译文，连续点击两次提交。 | 专项 25 例、类型检查、构建通过。安装布局中提交后禁用输入与换题，单次反馈得分 92，SQLite v009 仅一个 completed=1 回执，关闭桌面与 Xvfb 都退出 0。隔离环境仍有 D-Bus 和 Native 内嵌沙箱告警，未宣称系统安装或签名验证。 | 以该库验证无推测回填的 v010 升级，新批改单独进入学情。 |
| 2026-12-17 / Codex / B7bj 已完成 | 新增 v010 writing_grade_context 及 Drizzle 映射，用用户与请求联合外键关联评分回执，只保存语种、考点、时间、模型、量规及校验值；保留旧表及旧数据。 | 先红 9 例，完成后迁移清单、schema 一致性、目标升级 15 例 120 断言通过。索引冲突模拟半途失败，v009 表与旧分数字节不变，修复后只升级一次，验证跨用户外键、约束、级联和 v48 升级。 | 还需事务写入、学情读取与安装包升级验证。 |
| 2026-12-17 / Codex / B7bk 已完成 | 写作回执持有评分与元数据的同一即时事务；校验批改模型、量规、时间和本地校验值。practice-history 1.2.0 按用户语种只投影完成项，模型分数、重复与客观正答分开，摘要不含题干、反馈、原文或请求号。 | 先红（缺 1 条批改），修复后网关、模块边界、备份 12 例 166 断言通过。受控 62/92 分、并发重放、错题写入失败后本地恢复、用户与语种隔离、旧回执和修改分数/模型均核对。 | 补齐新请求语种保护、写入中断与界面验证，仍需全量门禁。 |
| 2026-12-17 / Codex / B7bl 已完成 | 为新批改加语种与考点保护；旧指纹仍先核对。用 SQLite 触发器模拟写入元数据失败，验证评分回滚和原请求防重。 | 先红（无语种、无可判定前缀也能批改），修复后专项 12 例 174 断言通过。元数据落盘失败不会生成成绩，重发同号仍阻止重复模型执行。 | 若外部已完成而本地连回执也未落盘，保持未确认，需要保留原答案，无法宣称自动找回。继续验证学情 UI 和缓存。 |
| 2026-12-17 / Codex / B7bm 已完成 | 学情逐条显示写作与翻译来源、考点、单题评分及模型，汇总只计模型批改数。补全三语模板考点名称。成功核对后只刷新对应学员与语种的作答记录，不论是否产生错题。 | 两个 UI 测试先红，接入后隔离子进程通过，写作 61、学情 69 条直接 DOM 断言通过。切换语种无旧评分，写作不改变阅读估计和阅读缓存。 | 更新使用指南；全量门禁进行中，随后安装验证。 |
| 2026-12-17 / Codex / B7bn 已完成 | 更新架构、交互、学习者模型、Beta 方案、运行手册、备份与两份使用指南，说明原模型重试、只查本机、旧回执、备份内容及单次评分的解释范围。 | 11 份文档 217 条相对引用可达，git diff --check 通过。扩大专项 75 文件 303 通过、9 条环境用例跳过。 | 全量和桌面升级结果待回写。 |
| 2026-12-17 / Codex / B7bo 已完成 | 通过 sqlite3 backup 为真实 Luna 译文测试库、此前从桌面备份恢复的题库各保留 v009 快照，在另两份副本执行 initSchema 和二次 runMigrations。 | 两库均从 91 张用户表到 92 张。90 张原业务表逐行摘要相同，仅 schema_migrations 更新，新增 writing_grade_context 空表，二次 applied=[]。升级前后完整性、外键无异常。 | 下一步用新包打开原隔离档案，验证 WebView 和备份。 |
| 2026-12-17 / Codex / B7bp 已完成 | 补上今日学习的旧草稿与冻结原模型草稿两条重开分支，并将 today-resume.dom 纳入专项。 | 第一次全量回归报旧草稿缺少「核对并重试」，原断言与保护措施冲突。改为无模型只显示「仅核对回执」，保存原模型时两个操作都可见。直接 DOM 34 断言通过，打开时零 POST。 | 重跑完整门禁，确认没有其他遗漏。 |
| 2026-12-17 / Codex / B7bq 已完成 | 按全测范围复跑 V1 现有专用语音用例，独立临时 HOME 与只读登录，原生 CLI 0.178.0，模型显式 gpt-6.3-astra low，Flite 随机数字，未改变全局模型或发送学习资产。 | voice 4 断言通过，agent 首段 9106 ms、完成 9177 ms，数字逐字一致。隔离内 CLI 提示嵌套用户命名空间受限。Luna 的音频能力仍是 unsupported。 | 继续对话连续性、隐私和中断模式，本测试未用真实麦克风。 |
| 2026-12-17 / Codex / B7br 已完成 | 按 V2 的 voice-dialog 模式，用两段不同的合成数字，在独立原生 Astra 同一线程依次请求。 | 16 断言通过，两轮分别 6929/2326 ms，第二轮同时正确复述上一轮和本轮数字。LexDistill 内存对话 2→4 条，对话台账和列表均未发现这两段录音的 Base64 前缀。常规 20 条跳过用例都已有分组单独执行结果。 | 只覆盖测试中的本地文字台账，不证明远端留存策略。核对原生中断并继续安装测试。 |
| 2026-12-17 / Codex / B7bs 已完成 | 以 voice-stop 模式要求原生 Astra 根据合成录音给出长回答，在首个文本片段后提交真实中断。 | 5 断言通过，首段 6085 ms，总计 6095 ms，收到确认和 INTERRUPTED / E_TURN_INTERRUPTED，仅 1 段增量，教练会话解绑。 | 尚未验证实体音频设备与教师标注。继续在隔离音频环境检查安装态。 |
| 2026-12-17 / Codex / B7bt 已完成 | 在续学用例更新后依次完成强制专项、类型、diff、全量测试、生产构建、冻结安装和厂商扫描。 | 首轮 1880 过、20 跳、1 败见 B7bp。复跑专项 76 文件 304 过、9 跳、0 败、2220 断言。全量 362 文件 1881 过、20 跳、0 败、11927 断言、110.54 s。跳过项的专项另记。Web 有大资源提示，依赖 763 安装项无变化，扫描 clean。 | Linux v010 候选构建中，继续独立安装验收。 |
| 2026-12-17 / Codex / B7bu 待验证 | 隔离根装入私有 PipeWire、WirePlumber 和 Pulse 兼容服务，无网络、无真实声卡或宿主会话。只用模拟音源重现日语声调跟读。 | 独立 GStreamer 采到非静音信号，旧候选却未显示授权窗口就直接提示「麦克风权限被拒绝」，未创建输入流，退出后服务和 Xvfb 均为 0。 | 检查 Tauri / WebKitGTK 设备授权；不能默认开启麦克风。先独立完成 v010 批改回执和备份验证。 |
| 2026-12-17 / Codex / B7bv 已完成 | Linux 测试 deb e7971c4239c9… 同版本隔离重装，确认包内外网关二进制相同。沿用 B7bi 档案从 v009 升到 v010，原题 92 分和反馈完整、0 条回填。 | 输入第二题时测试终端在 10 秒意外退出，未定位退出原因。重开首页可回第 2/3 题、75 字原答完整，无新增回执。手动选择 GPT-6 Luna low，双击提交非倒装译文，真实批改 72 分，1 条错题、1 份新完成回执。「全部作答依据」仅 1 条倒装句 72/100，模型 gpt-6-luna，阅读和常规正确率维持未知，完整性与外键通过。 | 继续验证 v010 单文件备份、换机恢复和已知音频问题。 |
| 2026-12-17 / Codex / B7bw 已完成 | 通过设置导出 1613824 字节单文件 grade.db，仅复制该文件到空白应用目录，断网且无 CLI 和 WebView 历史，两次启动新包。 | 92 张用户表逐行摘要相同。两份回执、一条来源和一条错题完整，学情原 72 分、引用和输入版本匹配，二次重开按考点汇总仍只计 1 次批改。两次退出 0，完整性与外键均通过。 | 备份只包括 SQLite。未迁移 WebView 中的待交卷草稿，也未在用户档案操作。排查 Linux 录音权限。 |
| 2026-12-17 / Codex / B7bx 已完成 | Linux 主窗口使用已经锁定的 GTK 0.19 与 WebKitGTK 3.1 Rust 绑定。新增 microphone_linux.rs 在本机来源收到纯音频请求时才弹出异步原生确认，默认拒绝。拒绝视频、屏幕、外站、并发以及过期、换页或窗口不可见的同意。15 秒截止早于录音端 20 秒。 | 从两个红测开始，完成后新用例和锁定离线 cargo test 13/13 通过，Cargo.lock 只增加对两个已有包的直接引用。 | 等待隔离安装中验证原生窗口与录音，未声称可在物理设备上工作。 |
| 2026-12-17 / Codex / B7by 待验证 | 重新打包并安装 ce92d9e17291…，在同一隔离 PipeWire 档案测试声调录音。 | 只有点击后才出现原生对话框；不允许以及重启后超过 15 秒未回应时无输入流。选择允许后现有 WebKitGTK 2.52.6 报 The MediaRecorder is unsupported on this platform，失败后无输入流，同一窗口可能沿用已经给出的同意。 | 继续验证支持的录音格式；不能将取得流视为录制成功。 |
| 2026-12-17 / Codex / B7bz 已完成 | 隔离 WebKitGTK 中使用合成流逐个调用 MediaRecorder，原环境 WebM 与 Ogg 静态声明为支持，实际构造全部失败。使用 APT 下载并解开经校验的 Ubuntu 包，在对照进程单独加载 libgsttranscode.so。 | 首次 Xvfb 启动缺 GLX，禁用后复测。只读挂载到 /usr 失败，改独立插件目录。增加插件后默认格式依旧失败，显式 audio/webm 与 audio/webm;codecs=opus 能 start，Ogg 与 MP4 仍失败。未安装到宿主。 | 统一声明 Linux 依赖，按支持能力选择可用录音格式，需验证产生真实采样及解码结果。 |
| 2026-12-17 / Codex / B7ca 已完成 | 跟读与发送前的助教录音复用 mic-recorder.ts。根据声明选择 WebM/Opus、WebM 或 MP4，使用一个录音器；不支持时给出明确错误，失败后不切换麦克风或重复采集。 | 两个依赖默认格式的用例先红，修复后跟读与助教直接 DOM 测试 2 项 67 断言通过，覆盖迟到授权、取消、最终音频块和显式发送。 | 接入 Linux 安装依赖和原生复测。 |
| 2026-12-17 / Codex / B7cb 已完成 | 在 Tauri 的 Linux deb/rpm 中声明 GStreamer 基础、常用和包含转码器的插件。使用 Ubuntu 临时 RPM 查询工具检查归档，不更改宿主依赖。 | 强制类型检查及两种构建成功，deb 1f0150ba3aba…、rpm 88ae267341b3… 均保留 GTK、WebKit 与三个插件依赖。RPM 中核对桌面、网关与 PDFium。独立合成流的解码探针曾两次超时，不能由构建推断采集成功。 | 继续在安装态验证，RPM 尚未在 Fedora 安装运行。 |
| 2026-12-17 / Codex / B7cc 待验证 | 独立运行 deb 1f0150ba3aba… 及只读挂入的 Ubuntu libgsttranscode.so。真实 GTK 允许后捕获隔离音源，2.8 秒结束或取消都能释放输入流；重复录音展示两次频率对照。 | 同一 PipeWire lex-synthetic 设备用 GStreamer 采 50400 个 48 kHz 样本，461 个整周期实测 439.999 Hz，桌面两次均错误显示 221 Hz。当前估计直接在 60–400 Hz 内取最大相关峰，将超范围信号解释为更低频率。 | 修正估计与范围保护，复核 UI 不显示误导性数值；音频用例不评价真人发音。 |
| 2026-12-17 / Codex / B7cd 已完成 | 固定 pitchy 4.1.0，先用 McLeod 方法估计周期再筛选频带，检测器逐窗复用。页面说明 60–400 Hz 分析范围，Linux 许可明确可能复用和超时拒绝。 | 红测复现 48 Hz 被判为 400 Hz、无效阈值被接受及边界误差。8/16/44.1/48 kHz 共 5 项 127 断言通过，包括边界 60/400（40 ms 窗容许 0.1 Hz 插值误差）、59/401/440 排除、谐波和噪声。录音 DOM 2 项 67 断言通过。 | 安装包仍需实测已独立量频的输入与无效输入，保留 B7cc 旧结果。 |
| 2026-12-17 / Codex / B7ce 已完成 | 为编码格式探测缺失增加明确错误，无编码器时不重试，设备或权限异常保留原始语义。 | 新测试先复现 isTypeSupported 不是函数，修改后 3 项 15 断言通过。B7cd 的 deb 90bc43710872… 和 rpm 55cd2a76e2a1… 均声明系统插件，归档含网关与 PDFium。该轮安装尚未含本行缺失探测的保护。 | 用隔离 Pulse 回环验证实际波形、录音释放和助教待发送，随后全量重建。 |
| 2026-12-17 / Codex / B7cf 已完成 | 用封闭 Pulse 回环和已知波形替换固定 440 Hz 的测试音源。在 B7cd deb 点击 GTK 许可后，依次跟读 440、220 和 300 Hz。 | WebKit 从同一虚拟设备采集，独立每次取 50400 个 48 kHz 样本。440 Hz 显示超范围提示且无数值。以 25 周期跨度中位数复核后两次为 219.982 和 300.000 Hz；两段均展示上次 220 Hz、本次 300 Hz。结束后音频图不再有 WebKit 输入。 | 修正 B7cc 所见误判。合成流不等同硬件或教师标注，继续助教暂存和丢弃。 |
| 2026-12-17 / Codex / B7cg 已完成 | 在 B7cd deb 与合成音源中核验助教录音。未检测配置时隐藏录音，使用独立登录探测到支持原音的运行时默认选项后才显示。 | GTK 授权后，手动结束和自动截止均成功编码，停在发送或丢弃选择，均点丢弃。第三次录音中关闭面板后 WebKit 输入连接消失，桌面及隔离服务正常退出。未发送这批波形。 | 真实模型语音验证见 B7bq–bs。补齐设置页设备测试的超时和主动释放。 |
| 2026-12-17 / Codex / B7ch 已完成 | 设置页设备测试设置 20 秒等待授权上限、30 秒自动结束，断开、隐藏和离页时清理定时器、轨道、音频上下文和电平。 | 先以无授权结果模拟缺少定时器，修复后 LINGUA_R08_REVIEW_CHILD=1 bun test r08-closure.dom.test.tsx 5 项 61 断言通过，旧回调不终止新会话。 | 重新执行强制类型检查、全量门禁、构建和实际设备页自动停止。 |
| 2026-12-17 / Codex / B7ci 已完成 | 更新运行时、交互、用户练习和工程手册中的 Linux 许可、设备测试、频带、插件来源与安装复核。 | 临时 Chrome 真实编码 bun scripts/ops/verify-coach-recorder.ts 产出 38444 字节规范 WAV，两个轨道 ended。220 处相对链接检查无缺失。gst-inspect 核到 Opus、Matroska 和转码组件，直接指向整个解包目录还会警告其他插件缺少依赖。 | 原隔离安装仅挂载需要的 libgsttranscode.so。继续复核干净构建，并检查全新操作系统依赖。 |
| 2026-12-17 / Codex / B7cj 已完成 | 音频与设备测试变更后执行专项、强制类型、git diff --check、全量测试、Web 构建、冻结安装和前端厂商扫描。 | 专项 79 文件 313 通过、9 条条件跳过、0 失败、2364 断言。全量 363 文件 1886 通过、20 条条件跳过、0 失败、12050 断言，113.95 秒。构建仍提示大分块，765 项安装无变更，扫描 clean。 | 条件用例见前述分批实测。继续独立快照和 Ubuntu 22.04 依赖验证，未触发远端 CI。 |
| 2026-12-17 / Codex / B7ck 已完成 | 将随 deb 提供的网关、PDFium 和冒烟脚本复制到独立目录，不带 node_modules，再做一轮可执行文件检查。 | 临时端口 43857，25 工具、题库、备份、优雅退出 0。首份双包 deb 的 SHA-256 90bc43710872… 在新 Ubuntu 22.04.5 空白容器中一致，APT 可解出 301 新装包。 | 下载后检查系统动态链接和 UI 实运行；容器不能证明实体机器或签名升级。 |
| 2026-12-17 / Codex / B7cl 已完成 | 临时 Git 索引导出树 2e89414fbbcc…，独立检出用冻结锁文件安装并按 Linux CI 顺序检查。 | typecheck、两段脚本类型、扫描、363 文件 1886 过 20 跳 0 败 12050 断言、Web 和 sidecar 构建、移走 node_modules 后 25 工具及题库备份冒烟、Rust 13 项均通过。重建 deb 7d5bdf06382b…、rpm ff7c0a1a2ffc…，归档及依赖无误。 | 使用本机 Linux，未跑远端 Actions。将新 deb 复装到 Ubuntu 22.04 临时系统，验证真实启动及电平。 |
| 2026-12-17 / Codex / B7cm 已完成 | Ubuntu 22.04.5 临时容器初始 101 包，APT 仅按本地 deb 声明安装，不使用推荐项。包含 GTK 3、WebKitGTK 2.50.4 和 GStreamer 1.20 系列插件。 | 首装完成后 402 包。APT 带 --no-download 复装本地包报路径非绝对，改用 dpkg -i 复装最新 7d5bdf06382b… 成功，dpkg --audit 和 apt-get check 通过。按包内 md5sums 复核一致，桌面 SHA-256 a0cb0b97a6b5… 与包内一致。新宿主编译的 pidfd_spawnp、pidfd_getpid 在 glibc 2.35 有弱符号 GLIBC_2.39 警告。 | 增加虚拟显示、字体和模拟输入工具，普通用户实测运行。未用开发机 GTK 或手工拷入插件。 |
| 2026-12-17 / Codex / B7cn 待验证 | 关闭临时容器全部外网，零宿主挂载。独立普通用户从首次引导建立日语档案，离线学习服务连接，音量测试授权后有读数，30 秒后清零，Pulse 输入已释放。 | glibc 弱符号未阻断进程。发现两个实测问题。低音量 10% 时使用未生成的 bg-tone-emerald-400，指示条空白。WebKitGTK 2.50.4 在 300 和 220 Hz 均有实际采集连接，但结束后无音频块。日志出现 GstAppSrc 缺少 automatic-eos 属性，暂不能据此定因。 | 修正电平展示和采样方法，验证不依赖容器转码的原始波形采集。重新跑两种环境。 |
| 2026-12-17 / Codex / B7co 待验证 | 重开安装版，仅在专用临时容器开启 GStreamer 录音诊断。 | 2.50.4 选择 audio/mp4 codecs=mp4a，报 capture-audiosrc1 not-linked，等 2 秒 EOS 仍转交 0 字节。系统已有 voaacenc、faad、mp4mux、qtmux；未装 avenc_aac。前一个环境选用 WebM 成功。两次退出均为 0。 | 测试 libav 对照，评估同一个 Web Audio 采样来源，优先避免多路径和静默换录。 |
| 2026-12-17 / Codex / B7cp 已完成 | 设置页按 2048 个时域样本的绝对峰值占满幅的百分比显示，复用共享 Progress 和现有可用双色主题，暴露可访问的 meter 语义。 | 首轮没有 meter；修复后设备与配置 DOM 6 项 71 断言通过，覆盖 -0.1、0.25、溢出、静音及关闭。另在临时 Ubuntu 增装官方 libav 后断网复测，仍 not-linked 且 0 字节，不将其列为解决方案。 | 两环境测试直接 PCM 采集。安装态复核数字和条形对应。 |
| 2026-12-17 / Codex / B7cq 已完成 | 在 22.04 的 WebKitGTK 回环页面用私有模拟设备验证 AudioWorklet。 | 初次实验的 GI 权限接口名不适用，改为读取音视频权限属性。在 16 kHz 创建实时上下文，1.6 秒只收 1920 帧，等首包后仍仅 2432 帧。按设备 44100 Hz 采集约 1.6 秒得到 75648 帧，再离线转换为 27446 帧 16 kHz，峰值 0.25、实测 220.34 Hz。 | 统一以原生频率采集，按样本数限长，助教在本机离线重采样。验证 Tauri 自定义协议和两种桌面版本。 |
| 2026-12-17 / Codex / B7cr 已完成 | 录音底层改为单次 Web Audio 采集。设备原生频率、单声道、隔离工作线程内有界缓冲、首帧触发、按帧自动结束、仅手动允许短录音、超时与关闭共享清理。音频不回放到扬声器。 | mic-recorder.test.ts 初次缺新入口。接入后实际运行处理器脚本与异常载荷共 3 项 18 断言通过，自动截长、手动不补零、空值、非有限值、短包、超长包、关闭幂等。 | 更新跟读、助教及真实浏览器验证脚本，仍待集成。 |
| 2026-12-17 / Codex / B7cs 已完成 | 跟读和助教共用原生采样，在跟读界面直接分析，助教端再用 OfflineAudioContext 转成 16 kHz 单声道 PCM16。移除旧编码转码和专用的结束事件处理。 | 真实 Chrome 虚拟麦克风生成 38956 字节 WAV，Gateway 校验通过，录完和取消的两条音轨均 ended。直接运行跟读和助教 DOM 2 项 62 断言通过，包含取消、换词、换语种、权限、断开和手动确认。 | 下一步构建原生包，在 22.04 自定义协议与现代环境验证，从零依赖安装再验证。 |
| 2026-12-17 / Codex / B7ct 已完成 | Chrome 验证脚本新增自动截止和严格 WAV 长度校验，离线安装 e67cf420a69d… 并核对包内全部 61 份哈希。 | 脚本初次从仓库根导入工作区别名失败，改为共享语音常量入口。真实 Chrome 手动 38956 字节、自动 928044 字节，三条轨道 ended。22.04 WebKitGTK 的 Tauri 内同一 220 Hz 音源显示两段 220 Hz。 | 确认二次跟读、音量指示和最小依赖。 |
| 2026-12-17 / Codex / B7cu 已完成 | 22.04 同次窗口第二次录入 300 Hz，随后切到设置测量音量并动态降低合成源输入。 | 两段均显示上次 220 Hz、本次 300 Hz。峰值 0.25 对应 25%，调低后 9% 仍有可见条形，30 秒截止时 Pulse 输入释放，应用退出 0。 | WebKitGTK 2.52 上不加载额外挂载的转码插件复测。 |
| 2026-12-17 / Codex / B7cv 已完成 | Ubuntu 26.04 用户态 WebKitGTK 2.52.6 与 PipeWire 私有回环，未装 plugins-bad、未挂入任何额外编码器。 | 同一个词连续录制 220、440、300 Hz。第一回合准确，中间一次无对照并提示范围，第三次上次仍为 220、本次 300。WebKit 释放连接，桌面正常关闭。 | 移除转码专用依赖，再验证最小 Ubuntu 22.04 安装及新版助教录音。 |
| 2026-12-17 / Codex / B7cw 已完成 | 移除空闲画布上的「无麦克风信号」，分别标记等待与结束。证据不足时保留邻近解释直到重录或清空，跟读进度提供可访问名称。Linux 包仅保留基础和常用 GStreamer 插件。 | 两项红测先复现无提示及空闲错误文案，直接运行 pronunciation-import-states.dom.test.tsx 后 12 项 114 断言通过。 | 构建最新包并在未安装额外插件的 Ubuntu 22.04 复测。 |
| 2026-12-17 / Codex / B7cx 已完成 | 根据实测更新 agent-runtime 与 engineering-runbook，标明源采样、手动和自动截止、时域峰值、最小插件以及旧转码方案失败原因。 | 221 处相对路径检查通过，git diff --check 通过。前一临时 Ubuntu 92 表 integrity_check=ok 和外键干净，关停容器。 | 在第二个干净 Ubuntu 中验证精简依赖；再次检查全量门禁。 |
| 2026-12-17 / Codex / B7cy 已完成 | 构建新版 deb 34bc8e5bc105… 和 rpm 907b646fbee7…，检查桌面、网关、PDFium 与插件清单，附加脚本类型检查。 | 两包只声明 base、good 和 GTK/WebKit。相同 Ubuntu 22.04 镜像，APT 新装 301→203 包，系统归档下载 185→126 MB。脚本独立 tsc 初次漏带 strict，报 ACP 与 Result 联合类型未收窄，按 tsconfig.base 的 --strict 复验通过。 | 完成 APT 安装与跨环境单文件验证，不把安装依赖变化记为升级流量。 |
| 2026-12-17 / Codex / B7cz 已完成 | Linux 26.04 的 WebKitGTK 2.52、PipeWire 与精简版 34bc8e5bc105… 复核助教原音。仅授权探测使用现有只读登录。 | 合成音手动结束、自动截止均成功进入待确认，丢弃后再录，录制中关闭面板立刻断开输入。WebKit 采集仅在录制期间出现。未点击发送。桌面与临时音频服务均退出 0。 | 继续新 Ubuntu 22.04 备份校验和多语言离线运行。 |
| 2026-12-17 / Codex / B7da 已完成 | 在第二个 Ubuntu 22.04.5 普通用户环境装精简依赖版 DEB，断网后只复制另一系统通过设置页导出的 1,613,824 字节测试备份，连续两次从桌面查询学情。 | 启动前 92 表逐行相同，两次退出均为 0，外键与完整性正常，无残留 WAL，90 表逐行未变，两张档案表仅 updated_at 变动。两份写作回执、四张卡、一个错题保留，倒装句 72 分带 gpt-6-luna 溯源，未把旧无来源批改当阅读能力。 | 本次只恢复数据库，系统权限与本机偏好不搬迁。接着在同一精简安装下以合成音源测试新录音链路，再独立迁移旧测验库。 |
| 2026-12-17 / Codex / B7db 已完成 | 在未装额外转码插件的 Ubuntu 22.04.5 正式 DEB 中用独立空目录首次开启日语声调练习。 | 虚拟源 220 Hz 两段都测得 220，切 440 Hz 后保留带外提示且不显示数值，换 300 Hz 后两段上次均为 220、本次均为 300。每轮结束采集连接消失，桌面退出 0。 | 证明精简安装的离线录音和逐次对照，尚未验证真实人声、物理设备和其他系统。下一项恢复旧测验库。 |
| 2026-12-17 / Codex / B7dc 已完成 | 另一全新用户目录导入 1,601,536 字节的 v009 模拟学员备份，实测精简安装离线升 v010。 | 恢复前 91 表逐行一致，启动新增 writing_grade_context，旧表只有迁移记录与两处档案时间戳变动。8 题版、8 来源、3 卷和 2 条审核保留。界面能继续第 1 题 A、已答 1/3 且未显示答案，旧卷仍为借助帮助、答对 2/2、得 3/3，首答 2/3 未混入。退出 0、外键和完整性通过。 | 验证本地备份及离线迁移，跨平台安装与签名升级仍单列，下一步双目录最终门禁。 |
| 2026-12-17 / Codex / B7dd 已完成 | 在 Fedora 44 官方基础镜像 aba5a404af21… 的无挂载隔离目录，用 DNF 关闭弱依赖安装 x86_64 本地 RPM 907b646fbee7…，未配置账号。 | 事务完成，rpm -V 与 dnf check 通过，GTK 3.24.52、WebKitGTK 2.54.3、GStreamer 1.28.10 base 与 good 已安装。桌面、网关、PDFium 已就位，桌面及网关 ldd 无缺失，已提供 pulsesrc 和 audioconvert 插件所在库。 | 本地 RPM 未签名。独立增加图形和模拟设备测试条件，验证真实启动与采样。 |
| 2026-12-17 / Codex / B7de 已完成 | 候选源码树 270b6012923d… 由临时索引导出并逐字节复核，在独立目录用 Bun 1.4.4、Rust 1.100.0 本地复跑 Linux CI，原索引未变。 | 冻结安装、强制类型、脚本检查、厂商扫描、363 文件 1,886 通过 / 20 条件跳过 / 0 失败 / 12,054 断言、Web 和网关构建、移走 node_modules 后 25 工具与作答备份、Rust 13 项全通过。工作目录与导出树一致。 | 本机执行。主 JS 仍有体积提示，未触发远端工作流。继续候选树门禁与 Fedora 运行时。 |
| 2026-12-17 / Codex / B7df 已完成 | 原 rc/desktop-beta 树执行 b7r11 顺序门禁，包含最新录音、设备和跟读。 | 79 文件专项 313 通过、9 条件跳过、0 失败、2,368 断言。强制 tsc、差异检查、全仓 363 文件 1,886 通过、20 条件跳过、0 失败、12,054 断言，Web 构建、冻结安装、SDK 扫描通过，与独立目录一致。 | 默认跳过的 20 条已按条件分组做过实测，见本表对应记录。构建有体积警告。继续 RPM 安装后验证与图文报告。 |
| 2026-12-17 / Codex / B7dg 已完成 | Fedora 44 补充虚拟 X11、Pulse、中文字体与 Python 图形驱动。初次测试驱动缺 cairo 类型库，容器单装 gobject-introspection 后运行，GStreamer 仍仅 base/good。断网、无挂载、普通用户。 | 已安装 RPM 从日语引导至跟读，系统录音确认后两段均 220 Hz，440 Hz 持续说明超限，300 Hz 两段上次 220、本次 300。另开窗口测试采集中换词、取消，分别在约半秒后核对采集连接已断，均退出 0。 | 仅虚拟设备。Fedora 截图工具提示 Glycin 未沙箱化，本轮只截取自产界面。继续验证 v009 跨发行版备份。 |
| 2026-12-17 / Codex / B7dh 已完成 | 从 Ubuntu 桌面备份一次性复制 v009 到空白 Fedora 44，真实 RPM 普通用户从「我的试卷」继续答题，从「我的学情」点导入填空的「核对原题」。 | 第 1 题 A 和独立 1/3 可见，历史共 6 条，核对跳到第 2 题，原答 In the shed、多种写法、借助帮助与 3/3 均保留。退出 0，旧 91 表中变动仅迁移与两处更新时间，新增写作来源表，完整性和外键正常。 | 该容器 PID 1 是 sleep，已退出的 WebKit 子进程为 Z 状态，销毁测试容器统一回收。另起空白档案验收日、韩样例。 |
| 2026-12-17 / Codex / B7di 已完成 | 在全新 Fedora 44 档案通过原生文件框选取用户指南 ja.json，署名 LexDistill 日语练习、获授权，预览并导入日语两题。 | 首次显示可写 2，使用帮助完成 2/2，提交前无解析，原答「としょかんで」匹配第 4 种写法并保留，单选 B 正确。同一来源再预览显示两题已在库中，可写 0 且不能重复确认。 | 继续在同一学员档案切换韩语，检验 CSV 和历史隔离。 |
| 2026-12-17 / Codex / B7dj 已完成 | 在同一个 Fedora 测试用户下切换韩语，通过系统文件框选 ko.csv，署名 LexDistill 韩语练习、获授权，按模拟考试提交。 | 原题库为空，预览 2 条。原答「2개」匹配「두 개」的合法变体，C 正确，整卷 2/2。我的学情只显示两条 ko.reading.detail、使用帮助、客观分各 1/1，没有日语题。 | 从档案切换时看到韩语设置仍显示 N5–N1，检查后端筛选与语种归属；对照英语样例。 |
| 2026-12-17 / Codex / B7dk 已完成 | 同一 Fedora 测试档案切到英语，系统文件框导入 en.csv。填空输入 In the shed，单选故意选错 B。保存暂停与恢复第 2 题统计的前后结果。 | 练习 1/2 原答 B 与参考 A 保留；恢复后英语仅两条，分别为 1/1 与 0/1。正常退出后 SQLite 各语种两题、一卷、revision 1，三个答案数组逐字保留，均标记 assisted，完整性及外键正常。 | 修正日语限定的生词设置和抽词档案读取，保留旧值和各种语种的作答。 |
| 2026-12-17 / Codex / B7dl 待修复 | 新增英语档案激活时读指定日语筛选、旧英韩档案含 JLPT 残值、三语设置切换的红测。 | b7-lang-red1 5 文件 18 过、3 败。默认英语弹窗能看到日语筛选，切英语后日语 N5 库漏过 N4 筛选，英语抽词还会访问日语掌握率。阅读代码另发现每日新词目标未用作抽词默认数。 | 按语种限定 JLPT，保留旧偏好，修正新词目标与实际默认值，再打包复测。 |
| 2026-12-17 / Codex / B7dm 已完成 | 抽词服务按请求语种读取档案。英语和韩语不读日语掌握率，忽略旧日语筛选和题源中的 JLPT 标记，协议对非日语返回 null。Web 开始使用共享响应校验。 | 日语筛选红测第二步误用未预置的 ja-n4-core，服务正确拒绝。改用同一 ja-n5-core 库，真实切换英语后日语 N4 筛选排除 N5、取消筛选后恢复且不改当前语种。daily-pick.integration 9 通过、49 断言。 | 不重写历史记录。继续档案表单与抽词页面验证。 |
| 2026-12-17 / Codex / B7dn 已完成 | 目标切换按当前预览语种渲染。仅日语展示 JLPT，使用共享 JLPT_ORDER 和 Button，英韩保存不携带该字段。每日目标复用三项已命名的 Slider，范围同步保存协议，明确打卡条件和默认抽词。韩语状态提示改用学员能理解的中文。 | 档案及导航组合 3 文件 10 过 84 断言，含默认英语、切韩语带旧筛选但保存不携带、切回日语读取 N4 再增选 N5。 | 仍需接入每日目标至抽词默认数，实装复验。 |
| 2026-12-17 / Codex / B7do 已完成 | 每日生词精学读取当前语种实际目标。0 提供只复习并跳转闪卡，允许主动选择另一批量，目标与 10/20 去重显示，课程仍按明确单元。按学员、语种与单元重新创建作答会话，前端复核词库、数量和语种对应等级。 | b7-lang-red2 先复现 0 不生效和非法响应直接通过。修复后 b7-lang-only 5 文件 23 过 155 断言，涵盖 0 无抽取、改为 7、临时选择 20 和回到 7 再提交。 | 临时数量不改档案。继续独立类型、真实客户端和最后两套门禁。 |
| 2026-12-17 / Codex / B7dp 已完成 | 仓内用户指南和工程手册加入每日新词目标、单轮调整、只复习、课程单元与 JLPT 筛选的使用及测试方式。增加真实英韩 starter 请求回归、显式课程不受每日目标 0 覆盖、错误回复不因词库名不同提前失败。 | 强制类型检查通过。b7-lang-more 5 文件 24 项通过、164 断言。 | 继续独立打包复验，不用测试副本中的用户设置代替升级结果。 |
| 2026-12-17 / Codex / B7dq 已完成 | 以精简版 RPM 2df873cb422d… 在离线 Fedora 复装，复装前后对照同一三语测试用户。包对照最初误查暂存目录中的 usr/bin，改为 rpm -qp --dump 与 sha256sum 校验桌面及网关，rpm -V 干净。最小环境没有 cmp，改为关库后 SQLite 双向 EXCEPT。 | 设置英语 7，真实抽取第 1/7。韩语 0，点击去复习闪卡进入真实空卡状态。日语 4 和 N5，第 1/4 显示電車。关库后 92 表仅两张档案、初次打开闪卡新增 study-basic 模板的 anki_card_formats 变动。原卷、原答、版本逐行相同。 | 日语首次勾选等级时出现的恢复按钮会把保存下移 16 像素，调整后再次复装并重开。 |
| 2026-12-17 / Codex / B7dr 已完成 | 日语恢复按钮始终占位，自动模式下禁用。避免第一次选择后推动等级选项和保存按钮。 | 新增恢复后仍在位、禁用、重新选择可用的断言。先报控件不存在，修复后直接 DOM 1 项、25 断言通过。此前独立快照 1889bfec827a… 已通过 Linux CI 命令，363 文件 1,891 过、20 条件跳过、0 失败、12,082 断言，Rust 13 过，25 工具与备份通过。 | 快照早于本行按钮修复，需再同步最后源码，并在 Linux 安装包核对坐标和重新读取偏好。 |
| 2026-12-17 / Codex / B7ds 已完成 | 对最后的设置页版本重新构建 Linux 两种本地安装包，独立检出快照并重新安装锁定依赖、强制类型检查、运行所有默认门禁及隔离 sidecar。 | 快照 1d12f7c6f91d，Bun 1,891 通过、20 条条件跳过、0 失败，Rust 13 通过，厂商扫描干净，Web 构建存在分块体积告警。移走 node_modules 后 25 个工具、测验、备份与退出 0 通过。DEB 摘要前缀 b9efbcad002c，RPM a595c6270053。 | 这是本机 Linux 验证。继续用最终 RPM 复装并复核三语参数和学习记录。 |
| 2026-12-17 / Codex / B7dt 已完成 | Fedora 44 断网容器最终重装相同版本 RPM，核对包及桌面和网关可执行文件，再用原临时档案操作保存与切换语言。 | rpm -V 无异常，重装至启动前数据库逐字节相同。1200×896 实测恢复自动、选择 N5、保存时按钮未移位。退出 0 后 integrity_check 正常、外键无误，92 张表双向比对仅两张档案表变化。英语 7、日语 4 配 N5、韩语 0，三卷六答及判定完全保留。原工作树复跑 328 项专项、1,891 项默认通过，分别跳过 9、20，均 0 失败。 | 整理可复核的截图、三语示例和交付边界。 |
| 2026-12-17 / Codex / B7du 已完成 | 在 1d12f7c6f91d 只读独立源码上新建临时 HOME，核对本轮条件测试。调整临时挂载路径后验证 CLI 0.178.0、Bun 1.4.4、合成语音和源码不可写。 | LINGUA_WINDOW_CHROME_CHILD=1 独立 4 项、17 断言通过。无登录挂载的 LEXDISTILL_LIVE_NEWS=1 下 news-rss 10 项、reading-review 2 项通过，含 3 条外网订阅及一次真实日语来源评分与摘要恢复。原生音频能力依次为 Luna 不支持、Astra 支持、Luna 不支持，0 提示。 | 以上含 9 项默认条件跳过用例，重叠测试不加总。继续对同一快照完成原生合成请求。 |
| 2026-12-17 / Codex / B7dv 已完成 | 同一独立树、只读登录、每组独立 HOME，真实 gpt-6-luna low 补题、一次性复盘、首段中断和普通助教中断。 | 生成 10,633 ms，同请求回放计时 0 ms，复盘 4,435 ms。人工复核录入的周五赶八点会议题引用和 B 一致，待审未计入覆盖。补题取消 37 ms、E_TEXT_CANCELLED、0 待审及卷，普通中断 39 ms，均通过。 | 计时只代表单例。核对最终线程恢复、词汇、教材和合成音频。 |
| 2026-12-17 / Codex / B7dw 已完成 | 同一只读源码复核运行时 resume 和 LINGUA_ACP_SPIKE=1。 | 两组分别 2 通过、33 断言和 2 通过、16 断言，包含 2 个默认条件用例。原生三步传码、旧端点 DELETE 200、同线程换新授权调用应用工具、关闭撤权通过。CLI 有嵌套命名空间和模型列表刷新超时日志，此次不影响已指定模型的实际回合。 | 继续核对后 6 项，保留上游诊断。 |
| 2026-12-17 / Codex / B7dx 已完成 | 同一独立只读源码运行 ChatGPT Native 的 vocabulary、lesson、chapter，均用合成内容。 | 4 项原生手动用例通过。仅目标词版本变更，日语新闻和教材追问各含对应证据，整章 write_vocabulary、write_exercises、write_grammar 各一次，重开和重复请求无第二次写入，端点 DELETE 200。 | 完成剩余两项单轮及同线程双轮原音，按测试名称核对 20 条跳过项。 |
| 2026-12-17 / Codex / B7dy 已完成 | 最终独立树一次性 HOME 运行原生语音，随后以完整测试名称比对两份默认日志和各组成功报告。 | 显式 gpt-6.3-astra low，合成五位数单轮 6,323 ms，双轮 6,472 和 2,372 ms，回复一致，文本台账与列表无对应原音前缀。两份默认清单相同，14 组日志逐名匹配 20/20 且每条仅出现一次通过。4 窗口、4 联网新闻、1 能力声明、9 Luna 和 2 Astra。 | 这些用例分组运行，未改变默认跳过策略。补充复现索引和报告，不把外部服务的留存、物理设备和学习效果算入。 |
| 2026-12-17 / Codex / B7dz 已完成 | 在 engineering-runbook 记录各组开关、名称比对、防止重复计数和两种 Linux 重装前后核对方式。在 agent-runtime 补上 lesson 原文证据核验。 | 含两份入门文档在内的 13 份文档 225 处相对路径全部存在，git diff --check 干净。 | 准备离线验收与试用材料，清理本轮测试环境。 |
| 2026-12-17 / Codex / B7ea 已完成 | 制作 15 页中英文技术名保留的中文验收与试用报告，嵌入 12 张测试档案实际桌面截图。 | 逐页检查 PDF 渲染、页码、中文字体和图文对应。修正临时检查路径，390×844 页面实测后收短封面文字。PDF 无外部 URI 和附件，HTML 不加载远程资源。 | 整理可直接导入的三语练习包，校验解压后的内容和操作说明。 |
| 2026-12-17 / Codex / B7eb 已完成 | 准备离线 HTML、README、按开卷时间记录的个人复测表、例题与指南。 | ZIP 10 项 CRC 和 9 项文件 SHA-256 均通过，所附 6 道题逐字节等于实测源文件，Markdown 相对路径齐全。逐页校验中文、页码、内部跳转和 12 张图，无远端图床依赖。PDF 摘要前缀 bdd6c0654a16，ZIP 55a7d07e6246。 | 收尾核对源码差异和测试进程，给用户报告与试用样例，不附登录、安装程序或学习库。 |
| 2026-12-17 / Codex / B7ec 待修复 | 收尾时在本轮临时目录观察到媒体和台账测试残留。新建独立 TMPDIR 与 HOME，限定 5 个测试文件，放入两条虚拟路径并在 afterAll 核对环境。 | 28 例业务断言通过，但每次多出两份媒体、两份 APKG 目录和一份台账文件。进程退出钩子无输出，改用测试收尾回调确证 ledger paths changed。档案迁移测试在初始化失败后也可能留库。 | 只改测试夹具，显式关闭连接、还原环境、清除各自临时目录，复验成功及初始化失败。 |
| 2026-12-17 / Codex / B7ed 已完成 | 测试用本机台账改为私有临时目录，恢复传入的 LEXDISTILL_ACP_LEDGER_PATH，保留旧变量；关闭测试网关、遥测、数据库并释放临时媒体。档案初始化与快照失败进入清理块。 | 同一 5 文件 28 通过、174 断言，afterAll 双路径保持不变，临时目录为空。 | 在独立树注入准备阶段失败并复验全套。 |
| 2026-12-17 / Codex / B7ee 已完成 | 在临时副本依次给档案快照前、台账重读前、APKG 导入后及媒体写入后注入异常。 | 四次分别捕获预期的唯一失败，四次独立检查 TMPDIR 均为空，临时探针删除，未改副本源文件。快照 2dabc44373c1 与原生实测 1d12f7c6f91d 仅差 4 个非原生测试文件及文档。 | 重跑两套默认门禁并逐名核对条件项。 |
| 2026-12-17 / Codex / B7ef 待修复 | 原工作树 b7r14 专项首轮 327 过、9 条件跳过、1 失败。 | practice-generation-states 子测第 553 行，收到了空题提示但按钮仍在「正在生成…」状态，未等 TanStack Query 重绘就点击了不存在的「生成新题干」。隔离副本全量仍在运行。 | 测试按可操作状态和失效状态等待，保留空题、回执和次数断言。另对照数据库外部媒体的恢复边界。 |
| 2026-12-17 / Codex / B7eg 已完成 | practice-generation-states 等生成按钮恢复、模型与深度到位、缓存失效和未确认状态再断言，移除对应的固定短等待。 | LINGUA_PRACTICE_GEN_CHILD=1 直接子进程独立连续 12 轮全部通过，每轮 10 项、185 断言，保留真实错误、空题、重复提交、语言和回执隔离验证。 | 复验库外媒体单独迁移与备份提示，再跑最终门禁。 |
| 2026-12-17 / Codex / B7eh 已完成 | 数据库快照验证增加独立媒体目录还原。修正设置、换机和数据库指南，说明 Anki 原件另存位置及旧目录处理。 | 快照能读取相对路径，但在无媒体的新目录取不到原件；复制完整目录后读取字节、媒体类型均一致。设置页先复现缺少提示，修复后 3 文件 17 通过、98 断言。独立树前版全量 1,891 通过、20 条件跳过、0 失败。 | 新增测例与设置提示需要再次打包和全量验证。目前库外媒体仍要手动另存。 |
| 2026-12-17 / Codex / B7ei 已完成 | 159a277afeed 独立快照按 Linux CI 重新执行，重建本地 unsigned 0.2.1，DEB 摘要前缀 b87d098e658e，RPM 09dd259c65f2。 | 锁定依赖、强制类型、脚本类型、前端厂商扫描通过。363 文件 1,892 通过、20 条件跳过、0 失败、12,085 断言，检查没有四类测试残留。Web 构建有体积告警，隔离网关、Rust 13 项通过。 | 在安装态复核备份新提示，原工作树对照。 |
| 2026-12-17 / Codex / B7ej 已完成 | 候选工作树门禁和两份跳过清单逐名对照。 | 专项 82 文件 329 过、9 条件跳过、0 失败、2,451 断言。原树全测 1,892 过、20 条件跳过、0 失败、12,085 断言，和独立树一致。强制类型、差异、Web、冻结安装和 SDK 扫描均通过，无目标测试残留。20 个名称唯一匹配先前的实测日志，相关脚本与模型业务实现无差异。 | 对比原生实测树，产品源码只有设置页备份说明一处文字差异。复核两包。 |
| 2026-12-17 / Codex / B7ek 已完成 | 最后 DEB 用测试根目录同版重装，初次 dpkg 的 PATH 无系统工具，补充系统 sbin 后成功。使用断网、只读叠加文件系统、空 WebView 的评分数据副本。 | 网关与编译结果相同，安装前后副本一致。窗口显示另存媒体目录与草稿说明。断网提示更新检查失败。学情仅显示一条 72/100 倒装句，原库两个回执和一个新版评分来源都未改。退出 0，92 表中只有两张档案表变化，完整性与外键通过。 | RPM 首次查询系统库锁出现告警，改用临时数据库逐文件校验和断网窗口复验。 |
| 2026-12-17 / Codex / B7el 已完成 | 临时 RPM 数据库查询清单，解包验证。首次把目录当文件算摘要，按清单类型区分后核对完 61 个常规文件的长度与 SHA-256、两个目录和实际文件集。 | DEB 与 RPM 的网关相同。最终 RPM 载荷在同一离线叠加根下运行，关闭后 92 表和两份回执结果与 B7ek 相同。备份区域提示和按钮一致。两张图逐像素核对仅左侧栏第 543 行有 7 个像素的微小差异，未判定全图相同。 | Fedora 实际安装测试见 B7dt，晚于该次的产品差异只有备份提示文案。更新可下载报告的门禁数据和媒体注意事项。 |
| 2026-12-17 / Codex / B7em 已完成 | 验收报告已按最终门禁修订，离线试用包新增 verification.json，包含两个本地源码树、构建摘要和条件测试逐名对照。 | 修正打包脚本字符串后，复核 15 页、12 张内嵌截图及 ZIP 的 11 项文件。PDF 摘要 d380f435fca6…，ZIP 5a748783ccea…，覆盖 B7eb 的旧摘要。此前 PDF 发送中断未取得回执，续接后两份文件均收到发送成功回执。 | 确认源码可恢复，仅清理本轮独立测试目录，保留候选工作树和日志证据。 |
| 2026-12-17 / Codex / B7en 已完成 | 恢复后核验分支、两张全测日志、安装包摘要、附件及本地补丁，按 git read-tree 与 git apply --cached 在临时索引回放。 | 候选基线 b26514e 上已含此前本地工作，共 257 个变动文件。从补丁恢复的源码树一致，包含未跟踪的新文件。与 159a277afeed 仅交接台账不同，候选真实索引仍为空。已确认没有该次测试进程、容器与挂载。 | 清理本次测试副本和合成临时数据，保留原工作树、报告、包及复核记录。 |
| 2026-12-17 / Codex / B7 已完成 | 本轮收尾仅清理已确认无使用者的 39 份自建临时输出及 61 份可追溯的合成测试残留，释放约 5.99 GiB。保留本地候选、测试报告、构建、日志和可恢复的补丁。 | 本地全仓与独立副本各 1,892 过、20 条件跳过、0 失败。20 条已分组实测并逐名核对。Rust 13 过，真实原生文本、合成语音、Linux 安装与恢复记录见 B7a 至 B7en。 | 建议 Linux 小范围内测。早期补题 HTTP 400 和测试驱动异常退出未定因，复测通过。仍有构建体积和 CLI 环境告警。远端 CI、签名跨版本、实机、其他平台与真实人群校准尚待验证。 |
| 2026-12-17 / Codex / M1 已完成 | assessment/material、generation 和协议复用独立回合及审核，预览绑定学员、语种、来源、权限和原文，逐字核对引用，事务写入待审题。 | 新测试先报 404，补齐后原文、大纲生成、审核集成 10 过，206 断言，含重放、跨用户、拒绝编造、开卷与交卷。 | 受控适配器验证。下一步用合成材料实测原生模型，M2 做网址读取。 |
| 2026-12-17 / Codex / M1 实测 | 增加独立 material 探针。 | 真实 codex-native GPT‑6 Luna low 合成图书馆通知，生成 11.46 秒，重放 1 毫秒，核对原文、模型和唯一待审记录，5 断言通过。 | 未发送学员材料。继续 M2。 |
| 2026-12-17 / Codex / M2 实现完成，公网待验证 | 新增 import/source，校验 HTTPS、公网 IPv4、逐跳地址、TLS 主机名、格式和 UTF-8，限 1 MiB。 | 受控 6 过 37 断言。单独 TLS 连接读到公开文本，完整网关实测 GitHub 两个公开文件因本机 DNS 返回 198.18 保留地址被拒，派发与写库均为零。 | 正常公网 DNS 下待验收。保持校验，M3 接入界面并说明限制。 |
| 2026-12-17 / Codex / M3a 已完成 | 桌面导入页复用 TanStack Query、模型选择和逐题审核，增加网址、TXT、Markdown、原文编辑、确认与取消。 | 先复现缺失入口，文件导入、大纲与原文 DOM 3 过。受控网络和模型，真实本机网关与临时数据库，覆盖修改后预览失效、审核、作答与解析。 | M3b 运行门禁并核对交付说明。 |
| 2026-12-17 / Codex / M3b 已完成 | 修正 Bun TLS 类型，增加日、韩语填空队列隔离，更新题库指南、架构与运行时说明。 | 初次 tsc 提示 RequestInit 缺少 tls，改为 BunFetchRequestInit。相关测试 138 过，1327 断言，强制编译和差异检查通过。 | M3c 全仓测试与构建。 |
| 2026-12-17 / Codex / M3c 首轮 | 全仓首跑 1901 过、21 条件跳过、1 失败。 | ../logs/m3-all.log 唯一失败为 gateway module boundaries (G5) > has no boundary violations。题库直接依赖课程内部网页解析。 | 共享 Readability 文本提取，保持 G5 原规则，增补恢复验证并重跑。 |
| 2026-12-17 / Codex / M3c 边界与恢复 | 抽取共享 infrastructure/article-text，保留原有 G5 清单；增加学员库备份重开与待审回执测试。 | 相关测试 152 过，1435 断言，含 G5、新闻正文、原文恢复、引用和零重复派发。 | 继续全仓门禁。增加独立 material-sidecar 合成验收，核对编译网关。 |
| 2026-12-17 / Codex / M3c 全仓已完成 | 共享层修复后重跑 bunx tsc -b --force、git diff --check 和 bun run test:all。 | 强制编译、差异检查通过，../logs/m3c-all.log 为 1903 过、21 条件跳过、0 失败。material 已单独实测，旧 20 条本次未另跑。 | M3d Web、冻结依赖、编译网关、备份和桌面 Rust 验收。 |
| 2026-12-17 / Codex / M3d 已完成 | Web 构建、冻结安装、专项脚本类型检查、供应商扫描、编译网关和普通冒烟全部通过。 | Rust 13 过。material-sidecar 真实 codex-native GPT‑6 Luna low HTTP 200，合成选段首次生成 15805 毫秒，重放 19 毫秒，备份中仅一条完成记录和一道待审题。原文、出处、逐字引用和模型均匹配，网关正常退出。 | Vite 有大分块及静态、动态导入混用提示。公网 DNS、安装包与远端 CI 本轮未验收。保留本地候选，未提交或推送。 |
| 2026-12-17 / Codex / N1 已完成 | practice-history 1.3.0 添加真实开卷交卷时间，分组计算独立新题的最近整卷样本和早前对照，学情页可回查原题。 | 首测时间字段被旧协议拒绝，添加后阶段、争议、学情、写作与 DOM 共 10 过 146 断言。 | 3 题、三分之二和相隔 24 小时是练习规则，不推断考试等级。N2 独立保存原文。 |
| 2026-12-17 / Codex / N2a 已完成 | v011 reading_materials 新增个人原文版本、摘要、分类和时间，独立于题库和模型请求。 | 新接口首测 404，补齐后迁移、表结构、跨学员、损坏拒绝和历史版本共 18 过 159 断言。 | N2b 核对原文曝光、备份和历史小测不变。 |
| 2026-12-17 / Codex / N2b 已完成 | 内置阅读小测排除已保存的同一材料，已提交历史按时间核对；备份重开后核验原文及待审题。 | 保存与恢复 5 过 66 断言，含开卷前、作答时、交卷后以及重放。 | 仅按规范化全文匹配，选段不等于整篇。N3 接入桌面。 |
| 2026-12-17 / Codex / N3a 已完成 | TanStack Query 读取原文库目录，按需载入单版，按名称、分类或网址检索，内容修改后重审。 | 先复现原文分类缺失。原文与文件 DOM 2 过，真实临时网关核对两版保存、重新进入、检索和旧版出题，受控网络与模型。 | N3b 验证选段隔离、随包网关与全仓门禁。 |
| 2026-12-17 / Codex / N3b 选段与分项实测 | 桌面选中第一句单独生成，校验全文未被替换，未选第二句不在模型输入。九道合成导入题在内存 SQLite 演练三组，模拟日期、真实判分和证据更正。 | 158 过 1488 断言，强制编译和差异通过。两组独立各 2/3，中间辅助全对仍等待复测，第三组跨天复现。暂停第一组一题回到等待复测，恢复后结果一致。无模型派发。 | 运行全仓和编译网关。 |
| 2026-12-17 / Codex / N3c 已完成 | 全仓测试、前端和随包网关构建。 | bun run test:all 1909 过、21 条件跳过、0 失败，12225 断言。Web、frozen、脚本类型检查、供应商扫描、sidecar 构建和离线冒烟通过，备份含唯一原文。 | Web 有大分块和混用导入提示。待 Rust 与单独的 material-sidecar。 |
| 2026-12-17 / Codex / N3d 已完成 | Rust 13 过，material-sidecar 编译网关实测合成通知及备份。 | GPT‑6 Luna low 首次生成 12309 毫秒，重放 1 毫秒。核对独立原文 1 版、已完成请求 1 条、待审题 1 条、引用与模型一致，外键和备份通过，网关退出码 0。 | 未重跑其他条件测试，用户画像分档未人群校准，M2 公网仍待验收。未提交、推送、跑远端 CI 或发布。 |
| 2026-12-17 / Codex / P1a 已完成 | next-practice 按阶段、同组近期表现和可组卷情况排序，按题源类型、考点、题型与标注难度匹配，过滤开过的原文。 | 首测 404。补齐网关后推荐、生成和审核 10 过、196 断言，含开卷前并发变化、跨用户、缺题、间隔与重放。 | P1b 在分项进度中展示推荐理由，手动确认开卷。 |
| 2026-12-17 / Codex / P1b 已完成 | 分项进度内显示选题依据、待练来源和题号，确认后开卷，失效推荐需刷新。 | 新界面先报缺少入口，接入后推荐和阅读报告 DOM 2 过。真实临时库确认预览时未开卷、不返回题干与判分。 | P2 同一原文多段确认和逐题审核。 |
| 2026-12-17 / Codex / P2a 已完成 | 选段同源、保序、总计最多 8000 字符，最多 5 段，一次请求每段一题，分别写入原文和来源摘要。 | 原协议拒绝多段，补齐后原文、生成和恢复 13 过、241 断言。错序、越权、缺题、重复或第二段引用错误均无部分结果。 | P2b 桌面选段、逐题审核和真实模型验证。 |
| 2026-12-17 / Codex / P2 原生验证 | 上次仅预览有记录，生成结果未知。独立合成灯塔与陶艺双段，以原生 Luna 一次生成并核对回执。 | material-batch 1 过、9 断言，生成 16722 ms、同请求回执 1 ms。逐段引用对应，但第一题 When 误配地点选项，语义未通过人工复核。 | 补充出题自检和审核提示，继续强制人工审核。 |
| 2026-12-17 / Codex / P2b 已完成 | 桌面可顺序加入、移除和预览选段，编辑后重审。回执逐批检查数量、去重。补充选项与题干自检及审核提示。 | 新增 DOM 先失败，补齐后单段、多段 2 过。受控模型仅收选段、无私人备注或来源，原文保留，逐题收录或弃用。 | P3 工程回归并复核原生输出，自检不能保证语义。 |
| 2026-12-17 / Codex / P3a 已完成 | 增补题干与选项语义自检后，同材料新隔离库复核并同步题库、画像和验证说明。 | 专项 45 文件 163 过、1537 断言。native Luna material-batch 1 过、9 断言。人工复核两题分别问地点与时间，选项和引用对应。样本有限。 | P3b 核对全仓与编译门禁。 |
| 2026-12-17 / Codex / P3 跨流程已完成 | 追加受控模型两批生成、先答三题、部分收录及弃用、补齐后再确认开卷集成用例。 | 原文集成 5 过、69 断言。1/3 后只推荐同组已审新题，待审、弃用、已开卷均排除，未额外调用模型或改变内置小测分数。 | 核对含新增用例的类型检查和门禁。 |
| 2026-12-17 / Codex / P3b 本机回归 | 强制类型、差异、全仓、Web 与随包网关。 | 全仓 371 文件 1914 过、22 条件跳过、0 失败，12274 断言。新增跨流程用例在原文文件跑完后加入，单独测试及网关类型通过。Web 有大分块与混用导入提示，冻结安装无变化，脚本类型、供应商扫描、编译与离线冒烟通过，备份核对且正常退出。 | 核对 Rust、编译网关单段原生生成与补丁。 |
| 2026-12-17 / Codex / P3c 已完成 | Rust 13 过，编译网关 material-sidecar 用合成图书馆通知验证单段兼容。 | 原生 GPT‑6 Luna low 生成 18449 ms、同请求回执 1 ms，引用与答案正确，备份、外键及退出码 0 核对通过。问钟点时一个干扰项仅含星期，仍须人工审核。 | 本地 rc/desktop-beta，未提交、推送、跑远端 CI 或验证安装包。分项门槛未校准，M2 公网待验收。 |
| 2026-12-17 / Codex / Q1 已完成 | AI 英语阅读直接问句的典型时间、地点与钟点错配在生成时拒绝，已有待审题显示原因并阻止批准。 | 灯塔复现先返回 200，修复后 400 且无落库。质量、生成、原文 14 过 231 断言。 | 本地规则覆盖有限，不修改历史成绩。Q2 验证独立盲答。 |
| 2026-12-17 / Codex / Q2a 已完成 | 新增 blind-check，单题单次授权。独立无工具会话按题目版本关联回执，复用题库模型互斥、取消和事务。 | 原路由 404，接入后质量、出题及恢复 14 过 229 断言。验证拒绝越权、同请求重放、盲答中禁止批准、分歧和无效输出不放行。 | Q2b 桌面逐题展示与原生错键样例。 |
| 2026-12-17 / Codex / Q2 原生首测 | 合成旧题 A 错 B 对。历史本地检查 6 过，旧错配不能批准，可正常弃用。 | 原生盲答 HTTP 200 返回 mismatch，未识别正确 B，断言失败。提示中干扰项语义有歧义。 | 明确区分事实不符的正常干扰项和选项类型错误，再做同题独立验证。 |
| 2026-12-17 / Codex / Q2 原生复核 | 细化盲答对干扰项的判断，不变更合成材料与原断言。 | native Luna low 选 B 并与错误参考 A 分歧，批准返回 400，待审状态保留。1 过 5 断言，10870 ms，查回执 1 ms。 | 样本有限，盲答仍需复核。桌面入口测试先失败。 |
| 2026-12-17 / Codex / Q2b 已完成 | 原文及大纲待审区共用盲答确认、模型选择、停止和结论展示。仅 AI 单选题开放。 | 多段 DOM 先报缺失按钮，接入后多段、单段及大纲 3 过，全仓强制类型通过。受控场景盲答只传四个字段，分歧禁用收录，一致仍须手动收录。 | Q3 编译客户端、首用走查和工程门禁。 |
| 2026-12-17 / Codex / Q3a 桌面走查 | 新编译 Tauri release 在 Xvfb 中用空白档案和合成旧题档案走查引导、今日、题库、大纲及原文入口。 | 两次均由关闭应用退出 0。空档可选小测，存量题库仅显示灰色待审，需绕行大纲。受控取消补测确认先 stop 后 close，7 过 61 断言。 | 题库增加继续审核，核对回执重现和审核后返回练习。 |
| 2026-12-17 / Codex / Q3b 已完成 | 题库首页显示待审核数量和继续审核入口，返回时保留筛选与选题，已核验回执重现。 | 入口回归先失败，补齐后多段和原文 DOM 2 过，退出重进无重复派发，分歧禁用，弃用和收录后可返回练习。 | 复核最终桌面构建、类型及全仓结果。 |
| 2026-12-17 / Codex / Q3c 工程回归 | 受控取消确认、全仓测试、前端构建、冻结安装、供应商扫描、网关构建与冒烟。 | 专项 171 过 1605 断言。全仓 372 文件 1922 过、23 条件跳过、0 失败，12342 断言。强制类型、最终入口增量类型和差异通过。Web 仍有大分块与混合导入提示，编译网关备份通过并退出 0。 | 核对 Rust 及重建后真实桌面。 |
| 2026-12-17 / Codex / Q3d 已完成 | Rust 13 过。最终 release 无安装包，Xvfb 独立档案重走题库首页、继续审核、盲答确认、收起、弃用、返回及正常关闭。 | 退出 0，隔离库仅合成题 excluded，0 条模型请求，完整性 ok，外键无异常。临时档案无登录，确认按钮禁用。付费盲答另由原生网关探针验证。 | 仅覆盖英语合成样例和主要入口。历史已收录题不自动变更，仍需人工暂停争议题统计。未提交、推送、运行远端 CI 或发布。 |
| 2026-12-17 / Codex / R1 已完成 | 今日页预加载后按自评增减入门门槛控制的步骤，保留课程单元、练习计划、历史记录与已答短练习。 | 先复现中级仍只有入门词汇。接入后计划、短练习、档案和练习运行 5 文件 66 过、367 断言。 | R2 补首选目标与首页修改入口，自评不等同实际测评。 |
| 2026-12-17 / Codex / R2a 已完成 | 首次引导显示各语种主目标和日常交流开关。分语种草稿只在当前引导保留，已有考试信息换目标前提示清除，回执核对交流选项。 | 新测试初始找不到目标，补齐后引导、档案、切换和目标 5 文件 16 过 50 断言。覆盖切换草稿、跨语种读取失败、回执不符不退出。 | R2b 今日页展示当前自评、目标与练习安排，说明已答短练习沿用旧目标。 |
| 2026-12-17 / Codex / R2b 已完成 | 今日页显示已载入的语种目标与自评，可直接编辑。中高级日常交流优先情境短练习，其他目标优先未完成的精读。已答短练习保留原目标。取消尚未完成的旧计划读取再刷新。 | 证实首选活动与自评提示原先缺失，修复后 7 文件 7 过，含按目标选择、完成后回归、已答内容保留、首页调整和失败状态。 | R3 复核实际三语切换、首次保存和重启。 |
| 2026-12-17 / Codex / R3a 已完成 | Linux Tauri release 在两个独立临时目录启动三次。英、日、韩切回英语后保存雅思、交流和中级，暂停后重启继续，打开目标编辑并取消。另测高级日常交流。 | 三次正常退出。雅思优先精读，日常交流优先情境题。两库目标、自评和继续状态符合预期，完整性均为 ok，外键异常为零。 | 高级自评与入门课程同时出现，需要说明两者关系。复核字母门和最终门禁。 |
| 2026-12-17 / Codex / R3b 已完成 | 有课程的中高级首页说明推荐依据与课程单元进度。学习核心对齐新建和已预加载计划的字母条件。 | 新增日、韩语字母条件与首页说明测试先失败，修复后 3 文件 29 过、106 断言。首轮门禁全量 1923 过、23 跳过，未计本次新增用例。 | 最终代码重跑门禁和桌面走查，保留自评与课程掌握分离。 |
| 2026-12-17 / Codex / R3c 已完成 | 复现首题前暂停、换目标、继续后刷新重抽的问题。短练习快照和回执加入可选 resumed 字段，兼容已有存档，继续后保留原题并显示原目标提示。 | 新测试和当时正在跑的全量都捕获旧逻辑把 CET6 换成交流、版本额外加一。修复后 3 文件 4 过、79 断言，覆盖页面重新请求、换题与交卷。 | 在固定版本上重跑全套门禁，用桌面核对首次暂停换目标和再次启动。 |
| 2026-12-17 / Codex / R3d 已完成 | 更新首次使用指南、路线、架构与 runbook。最终 Linux release 在 4 个临时档案启动 6 次。雅思中级首答前暂停，重启关掉交流目标、继续，二次重启。另测高级交流、日语 N3 中级、韩语 TOPIK I 零基础。 | 6 次均正常退出，每次验库完整性 ok，外键异常 0。雅思计划 ID 和首题不变，版本 2→3→3，档案关交流后原题提示仍在。交流优先情境题，日语优先精读，韩语保留入门词与谚文步骤。 | 最终全量和构建门禁。4 个档案仅为隔离验收，未作真实学员定级验证。 |
| 2026-12-17 / Codex / R3 已完成 | 汇总最终门禁，清理本轮 6 个临时测试目录和 3 个脚本。候选补丁与相对 Q3 的增量由临时索引生成。 | 中途两条任务退出 143，旧代码全量日志含暂停换目标的网关和界面失败。最终固定代码相关 255 过，强制类型、差异检查、Linux 桌面 release、全量 1925 过 23 条件跳过 0 失败、Web、frozen、脚本、供应商扫描、sidecar 构建及冒烟、Rust 13 过。 | 保留 Web 大分块与动静态导入警告。未跑真实模型、外网、安装包和远端 CI。下一步跟踪独立首答与隔日复测的一致性。 |
| 2026-12-17 / Codex / T1 已完成 | practice-history 1.4.0 按同一题目版本从自报独立新材料首答错误追踪跨日重做，取各题最近合格结果。首开距上次提交至少 24 小时，帮助或过早重做推迟下次窗口。原始记录与新材料阶段不变。 | 先暴露缺少版本和复测统计，再验证乱序、重叠、帮助、时间边界和同题多次，相关 5 文件 15 过 259 断言。 | 将仍错反馈到选题和学情，复核停用与恢复。 |
| 2026-12-17 / Codex / T2a 已完成 | 同版本独立复测仍错且未有更新的独立新材料时，优先从该分项选取三篇新材料。仍执行等待、题源和难度限制。推荐令牌覆盖复测统计。 | 首次复现两组新题达标后复测仍错却没有推荐。修复后推荐、恢复和算法 3 文件 9 过 90 断言，含分页、隔离、排除恢复、纠正后拒绝旧令牌。 | T2b 学情页给出复测依据和重练入口。 |
| 2026-12-17 / Codex / T2 已完成 | 分项页分别展示当前语种自评、独立首答和错题复测，列最近合格重做的已答对、仍错及待复测数和最早开卷时间。复用题库开卷和内置整卷重做。 | DOM 首测缺少首答错题提示，补齐后真实网关 DOM 2 过。查看推荐不泄露答案，重练打开预期单题版本。 | 受控三语对照、桌面走查、门禁。 |
| 2026-12-17 / Codex / T3a 已完成 | 用仓库三语题库将独立错答、间隔一天仍错、再隔天纠正写入同一临时用户各语种。 | 首次脚本误取目录未公开的 content.type，改用 type 后 5 过 78 断言。纠正后独立新材料仍为 0/1，跨日重做仅计 1 题。高级自评不变，改初级后历史与指纹相同。 | 日期为受控记录，需真实随访。隔离阅读小测的旧指纹，执行门禁与桌面验收。 |
| 2026-12-17 / Codex / T3b 已完成 | Linux release 使用独立合成档案复核两组新题达标后隔日仍错，再从分项进度开卷重练。 | 预览选出三篇未开卷材料，桌面提交独立正确作答后重启，原题纠正 1/1，新材料 3/3 不变，重练与旧推荐消失。两次退出完整性 ok、外键异常 0。 | 走查发现新材料分数需标明分母来源，且定级通过会改写 learnerLevel，当前值不能一律称作自评。 |
| 2026-12-17 / Codex / T3c 已完成 | “今日学习”和“分项进度”按真实含义显示学习档位，明确来源可以是用户自评或通过定级测试。推荐说明区分原题重做与新材料答对数。 | 新增文案断言先失败，首页、目标编辑和推荐 3 项通过。进行中的首轮全量也捕获新材料分母标签尚未更新的断言，1928 过 23 跳过 1 失败，已保留日志。 | 最终固定代码从头跑门禁，验证推荐区自身显示正确的分母。 |
| 2026-12-17 / Codex / T3d 已完成 | 初次固定版本相关测试 258 过 1 失败，阅读报告只有一组作答时也在通用说明出现“跨天复现”字样。通用说明只写门槛，状态词留给满足条件的分项。 | 保留原测试和首轮失败日志，未放宽断言。 | 复核未满足门槛的显示和全部门禁。 |
| 2026-12-17 / Codex / T3e 已完成 | 最终版相关 259 过，含单组未达标及推荐分母说明。另建合成档案复核 release，检查首次错误、重做后和重启后三处记录。 | 原题隔日仍错时展示新材料最近 3/3、早前 2/3 及建议三篇。独立答对后重新启动，新材料仍 6 题，跨日重做 1 题已答对，未重复开卷，无旧推荐。两次正常退出，数据库完整性 ok、外键异常 0。 | 全量和打包前门禁仍在执行。受控日期和合成题目不代表真实学员能力校准。 |
| 2026-12-17 / Codex / T3 已完成 | T1 至 T3 在 rc/desktop-beta 候选工作树完成。增量和全量恢复补丁使用独立临时索引核对。临时脚本和两份合成桌面档案已清理。 | 最终 t3pass 相关测试 259 过，强制类型、git diff --check、Linux release 通过，全量 373 文件 1929 过 23 条件跳过 0 失败，Web 构建、frozen、脚本类型、供应商扫描、网关构建及冒烟、Rust 13 过。 | 保留 Web 大分块和混合导入警告。未跑远端 CI、安装包、外网与真实模型，未提交。尚需真实随访并核对跨材料迁移，档案只有当前学习档位，无法倒推初始自评。 |
| 2026-12-17 / Codex / U1 已完成 | practice-history 1.5.0 独立重做成功后，为同组首开新材料单列成绩。重做与换材料各要求开卷前间隔至少 24 小时。同题持续答对不反复推迟窗口，后续合格重做又错则撤销该题起点。 | 首测缺少迁移结果，另纠正样例中后续两道新错题的分母。4 文件 16 过 208 断言，含整卷边界、乱序、旧材料、使用帮助、其他题源与难度。 | U2 核对新材料推荐、短缺、过期令牌与界面证据。 |
| 2026-12-17 / Codex / U2a 已完成 | 推荐区分重做后换材料验证与仍需巩固，应用原有分项和换材料开卷时间中较晚的门槛。令牌绑定证据。 | 首轮旧逻辑在纠正后无推荐或立刻开卷，改动后 2 文件 10 过 84 断言，覆盖纠正、材料表现与过期令牌。 | U2b 排除原文库已知文本，U2c 验证界面与依据定位。 |
| 2026-12-17 / Codex / U2b 已完成 | 对照本机原文库的规范化指纹和首次保存时间。出题池排除已保存同文，开卷中保存同文排除该题的换材料结果。一般首开分项仍按原口径。 | 首次复现保存后推荐仍有 5 篇，修复后剩 4 篇。4 文件 18 过 242 断言，覆盖大小写空格、交卷后存档不回溯、材料不足。 | U2c 加入原题和新材料证据入口。近义改写和外部阅读仍无法判断。 |
| 2026-12-17 / Codex / U2 已完成 | “我的学情 → 分项进度”显示换材料验证、起算时间和实际分母，可回查重做依据及新材料错题。推荐区明确独立新题与重做后新题的区别。 | 页面原先找不到换材料验证。接入后真实网关 DOM 3 过，含原卷题号定位、不提前展示答案、跨语种清除和原有阅读报告。 | 复核三语、桌面交卷重启和统一门禁。 |
| 2026-12-17 / Codex / U3a 已完成 | 同一临时用户三语档案分别从仓库样例独立首答、纠错再换三篇材料。 | 5 过 84 断言。各组换材料 2/3，回查指向第 2 题，改变档位不改变结果。 | 日期和材料均为受控样本，待验证实际桌面重启和全部工程门禁。 |
| 2026-12-17 / Codex / U3b 已完成 | Linux release 独立档案写入合成的错题及延迟纠正记录。经界面开三篇新材料，独立交卷并重启。同步用户指南、架构、模型规格和复核步骤。 | 首次验收脚本沿用旧的零待复测假设，实际新增两道错误。原库复核纠正 1、待测 2、换材料 1/3。重启后推荐另三篇，查看依据定位第 2 题，试卷仍 3 份。两次正常退出，完整性 ok，外键异常 0。 | 受控样本，真实随访待验。核对完整门禁。 |
| 2026-12-17 / Codex / U3 已完成 | U1 至 U3 完成换材料观察、推荐和受控桌面闭环，临时档案与探针均清理。 | u3 相关测试 264 过，类型、差异检查和 Linux release 通过，全量 374 文件 1934 过 23 条件跳过 0 失败，Web 构建、frozen、脚本类型、供应商扫描、网关构建及冒烟、Rust 13 过。独立索引验证相对 T3 增量和候选补丁。 | 保留 Web 大分块和混合导入警告。未运行真实模型、公网与远端 CI、安装包验收或真实学员随访。未提交推送。 |
| 2026-12-17 / Codex / W1 已完成 | practice-history 1.6.0 按同版本最近一次合格重做统计首答正确题的复测结果，校验分母，沿用 24 小时间隔。 | 新增回归先红后绿，算法、三语样例及 HTTP 共 16 通过。 | 观察结果无法证明遗忘原因。接入按分项确认的 AI 练习。 |
| 2026-12-17 / Codex / W2 已完成 | 复用当前语种、隔离模型回合与题库审核。按当前组独立证据生成本机预览，一次确认，发送与落库前重算，拒绝空证据引用。建议不写入数据库。 | 先复现无入口及切换语种后仍发送，再验证三语、越权、撤销、陈旧证据与无效结构。受控测试 22 通过，强制类型检查通过。 | 不能靠字段校验保证讲解正确。接入分项进度和待审核跳转。 |
| 2026-12-17 / Codex / W3a 已完成 | 分项进度展示首对复测，复用本机预览和任务取消，增加按组授权和审核入口。 | DOM 先红后绿，原复盘、迁移与定向练习 3 项通过，模拟模型确认实际发送字段等于预览。 | 增补进入审核页的校验，继续完整门禁与隔离桌面走查。 |
| 2026-12-17 / Codex / W3b 已完成 | Linux Tauri 隔离档案分两次启动，预览、展开收起、关闭。另用内存库通过 acp-client codex-native 单次调用 gpt-6-luna low。 | 两次退出码 0，3 卷 7 题、0 待审 0 模型请求，完整性 ok、无外键错误。首次隔离目录缺 CODEX_HOME，创建空目录后复核。独立 Native 探针首次模块定位失败，修正后合成首答 1/3 的预览和生成均 HTTP 200，生成 20.666 秒，依据 independent，1 道待审，核对原文与答案一致，网关关闭。 | 只验证一条英语样本，不代表多语质量。继续工程门禁和补丁还原。 |
| 2026-12-17 / Codex / W3 已完成 | 交付分项定向练习，补齐学习者模型、架构、运行时、使用指南和复核手册。 | 相关 275 通过，全量 1945 通过、23 默认跳过、0 失败。tsc、diff、Tauri --no-bundle、Web、frozen、脚本类型、供应商扫描、sidecar 构建与冒烟、Rust 13 通过。隔离试验目录已清理。 | 前端构建仍有大分块警告。未验证签名安装包，后续核对多语讲解与真实随访。 |
| 2026-12-17 / Codex / X1a 发现问题 | 新增日、韩三轮合成样本与按语种单独启用的原生出题、盲答探针。 | 日语首轮预览、生成与独立盲答 HTTP 200，答案一致，未自动收录。但讲解为日文，引用 independent，未针对换材料 1/3。 | 原断言只验非空证据和题目，补中文与证据优先级回归后重新验证。 |
| 2026-12-17 / Codex / X1b 已完成 | 本机按迁移、新材料、首对复测和错题重做选择优先证据，预览标明重点，讲解引用不符或明显语种错配整批拒收。 | 7 个预期失败转绿，算法、网关、DOM 共 21 通过。 | 字符检查无法证明自然语言质量。用新合成库重测日语和韩语。 |
| 2026-12-17 / Codex / X1c 部分通过 | 日语新样本按 transfer 讲解，题目问图书馆来访目的，盲答一致。 | 日语 3 次 HTTP 200。韩语生成在中文校验处被拒，未进入盲答，未留模型原文，无法断定是全韩文还是混合引文。 | 补单引号外语引文误拦测试、明确字段语言与错误定位，再单独验韩语。 |
| 2026-12-17 / Codex / X1 已完成 | 新增日、韩延期复测真机探针，中文句子允许外语引文，按字段拒绝明显错配。 | 单引号引文先红后绿，修正模拟测试选错待审语种后 14 通过。GPT-6 Luna low 日语引用 transfer、韩语引用 retained，中文建议可执行，两道题按原文核对且独立盲答均一致。各留一题待审，3 卷 9 条历史不变，隔离库关闭。 | 仅合成样本，同模型新会话盲答不能替代人工。接入本机每日建议。 |
| 2026-12-17 / Codex / X2 已完成 | 增加按当前学员、语种、UTC 日的本机可选加练。复用推荐及开卷事务，确认后开卷，分项与首页共享续答和今日交卷，剔除暂停统计的题目。 | 接口回归先红后绿，推荐、计划、起点和阶段相关 44 通过。验证旧日期、越权、草稿跨日、短缺、间隔、暂停及恢复，不增加冻结计划分母。 | 仅从有独立记录的导入或已审核 AI 分项选题。接入桌面。 |
| 2026-12-17 / Codex / X3a 已完成 | 首页加练卡片和分项页复用题源预览与确认动作，按学员语种隔离，保留原计划优先级。 | 今日学习 DOM 走过题源、开卷、保存、续答、交卷与复盘。原状态测试无 QueryClient，按组件边界隔离卡片并增加档案匹配断言后 4 通过，强制类型检查通过。 | 继续门禁与实际桌面重启验证。 |
| 2026-12-17 / Codex / X3b 桌面走查 | Linux Tauri 使用合成 7 题、1 道首错与隔日纠正。首页开卷、保存第 1 题退出，重启后续答同一卷，提交答对 2/3 并返回复盘。 | 两次退出 0，3 卷 7 题，无模型请求及待审题，完整性 ok、无外键错误。进度从 0/4 到 1/4，SQLite 核实 5 个作答对应活动 5 题，达到原 QUIZ 目标 5，未写手工完成标志。 | “不计入计划步数”容易误解，澄清做题量并补重放计数回归。 |
| 2026-12-17 / Codex / X3c 已完成 | 首页与指南改为“交卷计入今日做题量”。保留已有计数机制。 | 旧版文案断言先红，修正后首页回归通过。新用例验证原有 3 次活动，预览开卷草稿后仍为 3，提交 3 题并重复交卷后恰为 6，原做题目标已达成。首轮全量 1955 通过 25 跳过，Rust 13 通过。 | 正在最终源码重新跑门禁和桌面计数核对。 |
| 2026-12-17 / Codex / X3d 已完成 | 最终桌面构建以全新合成档案重复走查，核对题量、步骤、重启后续答同卷与复盘。 | 草稿后为 2 题、0/4 步。重启交卷答对 2/3 后累计 5 题，达成原目标，1/4 步。两次 3 卷 7 题、待审 0、模型任务 0，数据库完整性与外键通过，均正常退出。 | 核对最终全量门禁及补丁。 |
| 2026-12-17 / Codex / X3 已完成 | 今日加练完整接入，更新学习者模型、架构、运行时、复核手册和使用指南。 | 最终相关 286 通过，全量 1956 通过、25 默认跳过、0 失败。日、韩 focus 探针单独通过。tsc、diff、桌面 --no-bundle、Web、frozen、脚本类型、供应商扫描、sidecar 构建与题库/备份冒烟、Rust 13 通过。隔离桌面双启动验证计数，临时档案已清理。W3 增量与完整候选补丁可恢复。 | 前端仍有大分块告警。合成样本量小，尚未验证长期教学效果、签名安装包和外部 CI。 |
| 2026-12-17 / Codex / Y1 已完成 | 三语各 18 组固定预期回放，经内存 SQLite 实际导题和交卷。重做仍错且有足量较新证据时，首页与 AI 共用时序判断。 | 初轮 42 通过、3 组重复失误引用较早首答。修正后 54 组均匹配，含单次、提前与后续新证据，合计 85 测试通过。 | 样本为合成记录，检查标注难度一致性，不能推断教学效果。继续题目质量对照。 |
| 2026-12-17 / Codex / Y2a 已完成 | 冻结 30 道自编三语对照题与 W3、X1 的 3 道合成输出，扩展日语和韩语阅读单选直接问句类别校验。 | 初测 33 中漏拦 6 道，修正后预设 9 道显式冲突全拦、其余 24 道交后续审核。加入复合选项、整批拒收与待审保护，共 67 通过。 | 这是开发样例，需单独测盲答对错键、多解和缺依据的识别。 |
| 2026-12-17 / Codex / Y2 已完成 | 限制为单一直接提问，额外识别复合问句中的标点分隔，复用生成、待审、批准和盲答原校验入口。 | 补充日、韩复合提问首轮 2 项误拦，修复后共 69 通过。对照题 9/9 显式类别冲突被拒，15 道正常题未误拦，9 道语义问题需另审。 | 小样本通过不代表任意措辞均可识别。继续独立盲答和人工标注工具。 |
| 2026-12-17 / Codex / Y3a 已完成 | 新增独立 quality-panel 探针，在临时目录、内存库和隔离回合盲答，保留脱敏观察值。 | 首次来源编号不一致被本地拒绝，校正夹具后 12 次 Native 返回均与冻结预期一致。英日韩各 1 错键、1 多解、1 缺依据、1 正常题，均保持待审。 | 仅一次 GPT-6 Luna 合成小样本，继续盲评工具和统计。 |
| 2026-12-17 / Codex / Y3b 已完成 | 新增 eval:learning 离线报告、去答案盲评包、外部标注统计。按原题校验整套题，独立统计题意、难度和教学建议。 | 4 测试 88 断言通过，CLI 导出 33 项，空包标注 0、待审 33、一致率为空。重新回放 54 组零差异。 | 评审身份和独立性须线下核实。继续统一门禁和操作说明。 |
| 2026-12-17 / Codex / Y3c 复核中 | 回放结果固定为和预期一致的五项只读元组。 | 首轮相关测试 387 项通过，强制构建类型检查报一处只读元组与可变数组不兼容，门禁已停止。 | 修正后从头复跑。 |
| 2026-12-17 / Codex / Y3d 已完成 | 分离题包与评审说明，更新架构、模型、用户指南和工程手册。 | 独立解包核对仅有试题与说明。模拟完整填写时 33 项、3 份建议、12 条盲答均按实际分母统计。替换选项顺序被拒，未输出备注。模拟文件已移除。复跑 387 通过，强制类型与差异检查通过。 | 真实人工标注仍为零，等待全量门禁。 |
| 2026-12-17 / Codex / Y3 已完成 | 完成[三语回放与盲评](learning-evaluation.md)，评审附件仅包含说明和题目，保留逐题确认。修正新增样本尾部空行后另跑 47 项通过。 | 相关 387 通过，强制类型、差异、Linux 桌面无安装包构建通过。全仓 380 文件 2057 通过、26 跳过、0 失败，quality-panel 单独实跑。Web 构建提示部分分块超 500 kB。冻结依赖、脚本类型、厂商扫描、sidecar 构建及测验与备份冒烟通过，正常退出。Rust 13 通过，未见本轮遗留进程。 | 独立人工标注和真实随访待做。未跑远端 CI、签名安装或其余可选实网用例。 |
| 2026-12-17 / Codex / Z1 已完成 | 核对题库 CSV/JSON、教材 PDF/EPUB/MOBI 和两份 Rust 工程，记录 AgentPools 选型。 | 既有测试覆盖题库事务、PDF 目录与章节、EPUB 和未压缩 MOBI 入库。AgentPools 本地 9e434a9、上游主干版本与 npm 均为 0.1.11，离线核心和 acp-engine 测试 28 通过。 | 复用会话有泄露答案风险，保留当前 ACP 运行时。M2 实网、AgentPools 安装及真实模型组合未验证。继续出题校验。 |
| 2026-12-17 / Codex / Z2 已完成 | 新增 AI 题目校验，生成、待审、独立盲答与批准复用。拦截明确答案标记、不可见或视觉重复选项、纯标点引用和占位符答案。 | 10 项受控输出修复前均被接受。补测发现 A or B 作答说明误拦，收窄后 88 项通过，含第二题失败整批回滚、旧题拒绝盲答和批准、可手动弃用。 | 仅检查可明确判断的模式，无法单凭格式确认语义正确。继续真实模型与工程复核。 |
| 2026-12-17 / Codex / Z3a 复核中 | GPT-6 Luna 英文合成两段出题通过，按题核对了地点、时刻和引文。 | 日语定向生成在解析语言校验处被拒，HTTP 400，未进入盲答。原错误合并了两类原因，没有保留模型原文，无法确认其中哪种。韩语尚未调度。 | 加强提示并区分错误，保持校验，另做合成验证。 |
| 2026-12-17 / Codex / Z3b 发现漏检 | 区分讲解缺少中文与引号外假名或韩文，强化中文转述。 | 90 项通过。新日语、韩语均生成并盲答一致，复核发现韩语只说十点借书，却问几点去图书馆。记为一次语义漏检，保持待审。 | 增加同文换动作的三语正反对照，独立核对事实归属。 |
| 2026-12-17 / Codex / Z3c 已完成 | 生成和独立盲答均明确核对动作、人物与条件。加入三语同文对照，补充指南及运行说明。 | 首次抽取测试夹具带回旧来源号，本机拦截，修复后 event-pairs 实际独立盲答 6 次，3 道有据题选对，3 道关联动作题均判依据不足，含前述韩语原例。 | 仅一次小样本验证，不能保证杜绝语义错误。继续工程门禁。 |
| 2026-12-17 / Codex / Z3d 复核 | 使用正式 readAssessmentSource 读取公开 GitHub 原文，复测 M2。 | 宿主机解析结果仍为 198.18/15 保留地址，读取前被拒，未绕过、未落库。含题库和教材导入的 445 项专项通过，强制类型与差异通过。 | 正常公网环境的验证仍待完成。继续全量门禁。 |
| 2026-12-17 / Codex / Z3 已完成 | 完成出题、事件归属、真实合成验证和选型记录。最终英文双场所原文生成正确选中阅览室周二九点，重复请求只返回回执。 | 专项 445 通过，全仓 381 文件 2071 通过、27 跳过、0 失败。强制类型、差异、Linux 桌面无安装包构建、Web 构建、冻结依赖、脚本类型、厂商扫描、网关构建和测验备份冒烟均通过。Rust 13 通过。未见本轮残留进程或原生临时目录。 | 仍有 Web 大分块提示。原生分项记录见 Z3a–c，合成样本不能估算真实漏检率。M2 正常公网、独立人工标注、跨平台安装及远端 CI 未验证。本轮未提交或推送。 |
| 2026-12-17 / Codex / AP1a 已完成 | AgentPools 的共享和独占 acp-engine 按原 prompt 的 stopReason 核对取消，新增 CancelUnconfirmed。 | 取消回执后无结果、取消后正常完成等 3 项先报假取消，修复后 sidecar 10 项通过，邻接任务仍可执行。 | 受控引擎，未发布。继续隔离租约与关闭失败回传。 |
| 2026-12-17 / Codex / AP1b 已完成 | Rust 增加 request_fresh_lease，租约两端丢弃旧上下文并拒绝带恢复 ID 的引擎配置。关闭错误由 Close 返回。 | 关闭故障先复现 Ok 假成功。修复后 Rust 核心、引擎和运行时 53 项通过，覆盖显式结束、异常丢弃、连续交互和失败回传。 | 继续 Node 接口、打包与隔离测试。 |
| 2026-12-17 / Codex / AP1c 已完成 | Node 原生扩展、JS、类型声明提供 acquireFresh，旧扩展缺接口时不降级。 | 接口缺失先失败。隔离构建后 Node 18 项、Rust 工作区 87 项、Clippy 和格式检查通过。 | 补齐 Python 接口与实引擎探针。 |
| 2026-12-17 / Codex / AP1 已完成 | AgentPools 受控引擎测试与三端 API，Rust request_fresh_lease、Node acquireFresh、Python acquire(fresh=True)。 | 工作区 Rust 87、Node 18、Python 15 通过。Python 初次普通动态库链接缺 libpython，改用 PyO3 扩展模式验证成功。 | 仅源码与隔离构建，未发布。继续验证 0.4.9 引擎交付。 |
| 2026-12-17 / Codex / AP2 已完成 | 网关 engine:build 从锁定的 @yitom/acp-client/sidecar 编译独立候选并校验包版本，输出平台和 SHA-256 清单。 | Linux x64 0.4.9 原生引擎握手通过，隔离目录用 AP1 本地 Node 构件连接 codex-native 和 gpt-6-luna low，首租约回显随机码、次租约返回 NONE，关闭错误和 worker 异常均为零。 | 只做候选验证，正式 App 未依赖私有构件。跨平台打包、正式发布待验。继续混合 PDF。 |
| 2026-12-17 / Codex / AP3 已完成 | PDF 切片按页识别 Image 元素和无字页面，保留有页眉的扫描页，过滤图像占位符。验证图片与物理页映射、目录完整性、取消和缓存。 | 原混合夹具 3 页全烘图，首次改造误将图片占位当文字。按元素分类后 38 项通过，含混排、乱序与目录回归。 | 含小图标页面也会渲染，仍受目录附件预算限制。继续 PDF 试卷识别。 |
| 2026-12-17 / Codex / AP4a 已完成 | 新增本机 PDF 预览和单次授权，最多 3 页，复用隔离模型回合、请求账本、事务与待审流程。 | 端点首测不存在，首次实现又发现摘要顺序不一致，统一规范化后 37 断言通过。核对仅发送选页、不传文件名，预览篡改、跨用户、来源缺失、重复题、部分结果整批拒绝。 | 继续桌面入口及原生视觉验收。 |
| 2026-12-17 / Codex / AP4b 已完成 | 新增 pdf-exam 条件原生探针，隔离两页合成试卷，仅发送第 2 页。 | GPT-6 Luna 识别 am、is、are 与卷面键 B，保留待审。首次 11778 ms，同请求回放 2 ms，8 断言通过。 | 真实样本限一次英文单选。继续桌面入口和整体验证。 |
| 2026-12-17 / Codex / AP4 已完成 | 桌面题库新增 PDF 试卷选项，预览后单次授权，复用已有模型选择、停止、回执与逐题审核。 | DOM 首轮发现无卷面键时无法按既有规则确认，新增独立 inferred 证据类型，不修改生成协议。3 项集成测试 41 断言通过，覆盖来源保留到交卷。 | 选 1–3 页，试卷 16 MiB 内，最多 5 道单选和单空填空，识别完整性需核对。继续批量隔离验证与门禁。 |
| 2026-12-17 / Codex / AP4d 已完成 | 审核时保留原卷和页码，收起发送按钮，收窄交卷状态和回执类型。 | 首轮相关用例 468 通过，tsc 报两处测试类型问题。新增原卷断言先红，修正后 DOM 和后端 3 项通过。 | 全量复测中，继续 AP5 批处理。 |
| 2026-12-17 / Codex / AP5a 已完成 | AgentPools Node 新增 askFreshBatch，限定并发、每题新会话、按输入顺序回传，排队与运行中均可取消。 | 新增 3 项用例先红，编译扩展后 Node 21 项通过无跳过，覆盖教材与含图试题并发、排队撤回、取消时晚到成功和邻居继续运行。 | 模拟引擎验证，继续独立 Bun 加载与真实批量验证。 |
| 2026-12-17 / Codex / AP5b 已完成 | 独立 Bun 可执行文件加载隔离构建的 Linux x64 addon，核对 0.4.9 引擎摘要后使用 codex-native。 | 受控引擎及 gpt-6-luna low 各 3 条，2 路并发，合成章节及试题随机码按序相符，第三条独立会话返回 NONE。结束时活动与排队均为 0，关闭错误和 worker 异常均为 0。 | 独立验证未装入正式网关。待官方依赖和多平台验证，继续总门禁和恢复校验。 |
| 2026-12-17 / Codex / AP5c 候选已验证 | 加入双路同时中断、超额拒绝、已撤回零发送及复用回归。 | AgentPools Node 22 项全过。候选 bunx tsc -b --force、专项 468、test:all 2076 通过 28 跳过 0 失败，桌面 no-bundle、Web、脚本类型、冻结安装、供应商扫描、sidecar 构建与冒烟、桌面 Rust 13 项通过。pdf-exam 单独真机通过，其余跳过项本轮未逐项重跑。 | 暂不发布上游或切换应用调度。继续交接与还原核对。 |
| 2026-12-17 / Codex / AP5d 已完成 | 更新运行时、架构、工程手册与试卷指南。独立索引保留 LexDistill 全候选、本轮增量与 AgentPools 补丁。 | Node 声明额外加载 Bun 全局类型时第三方声明冲突，改用目标环境 tsc --strict --types node --lib ES2022 通过。修复文档尾空行。两库 diff --check、反向校验和候选从 HEAD 重建、撤回至 Z3 通过，原暂存区未动。清理专用 Cargo 缓存，保留模拟引擎后 Node 22 项重跑通过。 | Linux x64 隔离候选，无推送、签发或自动替换。下一步等待上游正式版本并验证各平台随包接入。 |
| 2026-12-17 / Codex / AP6 开始 | 远端 master 与 v0.1.11 均为 9e434a9，npm 核对 agentpools 0.1.11 和 @yitom/acp-client 0.4.9。 | 新增公开枚举变体影响 Rust 穷举匹配，准备 0.2.0，沿用 0.4.9 引擎。 | 公开发布另行确认。先做独立构建与同版本核验。 |
| 2026-12-17 / Codex / AP6a 本机已验证 | AgentPools 0.2.0 清单、锁和 API 文档一致。 | check_release_versions 13 份清单匹配，Rust 87、Node 22、Python 15 全过，fmt、Clippy 通过。 | 公开发布授权待定。并行开始 AP7 按原件恢复，沿用现有题库任务状态和事务。 |
| 2026-12-17 / Codex / AP7a 已完成 | v012 新增 assessment_pdf_ranges，关联同学员和语种的请求，记录页码与 SHA-256，状态复用原回执。 | 新增回归先报缺表、预览缺进度。迁移、schema 与备份 23 项通过，含 v11 原回执不变、越界和跨学员拒绝。 | 不为旧记录推断范围。继续网关恢复与 UI。 |
| 2026-12-17 / Codex / AP6b 已完成 | 新增 release.yml 离线安装冒烟。上游按平台清单定位 .node 文件。 | 首轮真实 tgz 在 Node 可加载，独立 Bun 1.4.4 报 native addon is missing。修复后 Node、编译 Bun、受控双路 3 条任务、22 项 Node 测试通过。 | 只测 Linux x64 直接安装两个 tgz，平台依赖装配仍需 Actions 演练。 |
| 2026-12-17 / Codex / AP7b 已完成 | 网关在模型请求事务中登记页组，预览按用户、语种和本机原件摘要查进度，重叠页在调用前拒绝。 | 试卷和题库生成 10 项通过，复选改名、跨用户、跨语种、同名异卷、跳过已完成页均已覆盖。 | 继续测试停止未确认后的重新授权，补桌面续做。 |
| 2026-12-17 / Codex / AP7c 已完成 | 桌面展示已处理页数，重叠页仅可核对或预览下一页。未确认时须手动核对后重发，并绑定当次冲突记录。 | UI 缺提示的回归先红，修复后 5 项 65 断言通过，覆盖未确认时拒绝普通发送及翻页不触发模型。 | 继续真实数据库关闭重开、备份恢复与整仓门禁。 |
| 2026-12-17 / Codex / AP7d 已完成 | 用独立文件库执行试卷识别，生成快照，分别重开原库与恢复库。 | PDF 后端 5 项 76 断言通过，重放请求零模型发送，页码、待审题、外键均正常。 | 继续整仓门禁与上游预检。 |
| 2026-12-17 / Codex / AP6c 已完成 | 移除 Cargo、PyPI 发布任务忽略错误的设置，保留原来的独立渠道，校正发布说明。 | YAML 校验先报告两个失败被忽略的任务，修改后 3 个任务都传播失败。五目标预装配因本机没有 Windows 二进制而拒绝。 | 不伪造其他平台构件，单独验证 Linux 子集。 |
| 2026-12-17 / Codex / AP6d 已完成 | 在临时副本限定 x86_64-unknown-linux-gnu，使用上游锁定的 napi 工具只装配不发布。 | 根包生成精确可选依赖 agentpools-linux-x64-gnu 0.2.0，离线装入空目录后 Node 与编译 Bun 均成功加载。正式清单保留五平台。 | 继续用该安装副本做原生批量验证。 |
| 2026-12-17 / Codex / AP6e / AP7e 真实模型已验证 | 临时 npm 安装目录搭配独立 Bun 和 0.4.9 引擎执行 3 条合成任务，网关另测单页合成试卷。 | gpt-6-luna low 双路按序返回，新会话无之前的码，队列、活动、关闭错误与异常线程均为零。试卷第二页识别 10542 ms，原请求重放 1 ms。 | 首轮大范围专项遇到模拟旧档案未移除 v012 表，修正测试夹具后专项 472 项及类型检查通过。继续全仓与发行包核验。 |
| 2026-12-17 / Codex / AP6f Rust 已验证 | 按 workspace 内部依赖顺序离线打包，排除两项语言绑定。 | cargo package --offline --locked 在临时注册表解包验证 6 个 crate 全过。 | 未上传注册表，Python wheel 及 sdist 核验中。 |
| 2026-12-17 / Codex / AP6g Python 已验证 | Linux x64 构建 ABI3 wheel 和 sdist，空虚拟环境离线安装 wheel。 | 15 项测试通过无跳过。 | 只覆盖本机 manylinux_2_39，其他平台仍需 Actions。继续共享引擎异常退出验证。 |
| 2026-12-17 / Codex / AP6h 已完成 | 增加共享引擎接收两项请求后异常退出、下一项重新建会话的受控回归。 | 首次模拟器恢复时仅发结束码，扩展正确拒绝空回答。补齐真实协议文本块后 23 项 Node 测试通过，无跳过。故障两项均失败，无重发，下一项收到正确文本。 | 共享进程故障可影响该进程内的多项请求，不能承诺进程级隔离。 |
| 2026-12-17 / Codex / AP6i 本机收尾 | 汇总 6 个 crate、Linux 目标 npm 根包及扩展、wheel 与 sdist，逐一核验 SHA-256，回收临时安装副本与 2.8 GiB 专用 Cargo 产物。 | 10 份摘要均匹配。两库临时索引恢复已核对，原暂存区不变。 | Linux 目标子集只用于本机验证。五平台制品须在 Actions 重新构建，未推送、未发布。 |
| 2026-12-17 / Codex / AP7 已完成 | 完成 v012、按页组续做、重叠拦截、未确认重发授权、真实备份恢复。LexDistill rc/desktop-beta 工作树基于 b26514e，AgentPools 基于 9e434a9。 | 复测类型、专项 472、test:all 2080 通过 28 跳过 0 失败，no-bundle 桌面、Web、冻结安装、脚本类型、供应商扫描、网关构建与冒烟、桌面 Rust 13 项均通过。原生 pdf-exam 另测通过，其他默认跳过项未逐一复跑。 | 每批仍需手动选页确认，旧版无范围记录无法追溯重叠页。AP6 待推送及公开发布授权，正式应用尚未切换，跨平台与真机安装待验。 |
| 2026-12-17 / Codex / AP6j 已推送 | 用户已确认按顺序演练、发布与固定版本接入。上游 9e434a9 快进至 932d235，严格按已验补丁提交。 | 主线与 v0.1.11 一致，0.2.0 未占用。GitHub CI 50015914193 与 publish=false 演练 50015916662 已启动。 | 待核对五平台构件与门禁，通过后再打标签。 |
| 2026-12-17 / Codex / AP6k 常规 CI 通过 | GitHub Actions 50015914193 的 Rust 与五平台 Node、Python 共 11 项成功。 | 隔离试验将扩展与 acp-client/sidecar 编入同一程序，在空目录独立启动，gpt-6-luna low 正确读取合成图中 6 位码并正常关闭。 | 试验不进入应用，待演练产物复核和正式版本。 |
| 2026-12-17 / Codex / AP8a 路由已验证 | 依赖注入限定 PDF 识别，匹配所选运行时，同时保留型号和深度校验。 | 新增测试先发现导入适配器未收到图片，修复后 HTTP 和模块边界 13 项全过。模拟故障没有另走默认模型。 | 应用尚未引用任何未发布包。待演练与正式发布。 |
| 2026-12-17 / Codex / AP8b 隔离试验已验证 | 将一批选页限定在一次性只读目录、原生引擎和新会话，验证模型替换、工具、截断、晚到成功及关闭。 | 首次释放模拟只拒绝 delete，后续 close 实际成功。模拟两者同时失败后正确拒绝结果。候选 3 项 26 断言通过。 | 尚未装入应用，待官方版本复测。 |
| 2026-12-17 / Codex / AP6l 演练构建已通过 | release.yml publish=false 的 Rust 和五平台 Node、Python 全部通过。 | SDK 0.4.9 保持锁定。 | 等待 npm、Python 汇总与 12 份制品复核。 |
| 2026-12-17 / Codex / AP6m 演练已通过 | GitHub 50015916662 的六个 npm 包、五个 wheel 和一个 sdist 已下载复核，Linux 包离线加载成功。 | Windows Python 包仅多 144 处 CRLF，规范换行后内容与提交一致。平台依赖均为 0.2.0。 | 下一步为已验证提交创建 v0.2.0 标签并执行 publish=true。 |
| 2026-12-17 / Codex / AP6n 发布已启动 | v0.2.0 远端标签已核对 932d235038a1fecf1efa008ef4f9eac086760f2d。 | GitHub 50017816577 在该标签运行 publish=true。 | 分别核对三个渠道，等待 npm 正式包后再锁定应用依赖。 |
| 2026-12-17 / Codex / AP8c 演练归档独立预检 | 临时源码副本使用五平台演练中的 Linux x64 与根 tgz。网关打包时静态嵌入原生库，独立子进程由同一网关的 --acp-engine 入口启动 SDK。 | 9 项集成、网关与脚本类型、构建、离线冒烟和真实合成试卷冒烟通过。识别 11943 ms，重放 2 ms，答案 B、页组、备份、正常退出均已验证。 | 仅预检，尚未替代正式注册表安装和应用门禁。 |
| 2026-12-17 / Codex / AP8d 引擎入口已预检 | 临时副本在真实 PDF 请求时才加载原生模块，常规冒烟增加 --acp-engine 就绪、锁定版本、零建库与 EOF 退出断言。 | 旧二进制对照会启动普通网关，候选通过握手与题库、备份、退出复测，类型通过。 | 应用待正式版本。GitHub 提示 macOS arm64 容量受限，未改用替代架构。 |
| 2026-12-17 / Codex / AP6o 工作流通过，核对渠道中 | [正式发布](https://github.com/yitom486/agentpools/actions/runs/50017816577) 的 17 个任务成功。 | 12 份归档内容、PyPI 六份摘要和六个 crate 的校验和及源码提交均匹配。npm 日志六包发布成功，本地查询四个包暂时缺少新版本。 | 等待官方源可见，不重复发布，不用开发机路径代替。 |
| 2026-12-17 / Codex / AP6p 完成 | 上游 932d235 的 v0.2.0 已正式发布。 | npm 主包和五个平台包均匹配归档 SHA-512，PyPI 六份 SHA-256 和六个 crate 校验和、版本、提交均匹配。 | AP8 只安装正式版本。 |
| 2026-12-17 / Codex / AP8e 故障预检通过 | 增加超时中断和双任务单引擎崩溃测试。 | 演练副本 5 项 36 断言通过，故障请求未重发，另一任务完成，目录删除。 | 正式依赖安装后复验。 |
| 2026-12-17 / Codex / AP8f 正式依赖已锁定 | 候选网关接入 0.2.0，增加静态内嵌、SDK 子命令、离线与真实冒烟、并发故障测试和 CI 脚本类型门禁。 | 锁文件仅增加主包和五个平台依赖。首次安装 Linux 可选依赖下载返回 404 但 Bun 返回零，另行核对加载结果。 | 待默认下载地址同步、冻结安装与构建验证。 |
| 2026-12-17 / Codex / AP8g 直接调用基线 | 保留 16:51 的 AP7 网关和 PDF 运行库，在临时库用原生 gpt-6-luna low 识别同一份合成试卷第二页。 | 原有直接调用成功，用时 10528 ms，重放 1 ms，答案 B，待审、备份、退出正常。约 50 ms 间隔采样，网关及子进程 RSS 之和峰值 625.2 MiB。全仓和脚本类型检查通过。 | 单次样本且含共享页，待与正式依赖包对照。 |
| 2026-12-17 / Codex / AP8h 正式版专项通过 | 原始地址 404 缓存有效期 300 秒。过期后同一锁文件冻结安装，直接加载 AgentPool 成功。 | 478 项专项、3184 个断言通过，覆盖原生路由、会话隔离、停止确认、晚到成功、超时、崩溃、清理和回执。 | 继续桌面构建、全量门禁、解包实测。 |
| 2026-12-17 / Codex / AP8i 构建通过 | 全部六个 npm 默认 tarball 与锁文件、发布归档逐字节摘要相符，重新执行强制类型检查、差异检查、Tauri release 无包构建。 | 全部通过，构建命中原生库嵌入校验。 | 全量测试进行中。另设目录生成本机 Linux deb，不改原有安装包。 |
| 2026-12-17 / Codex / AP8j 安装包离线通过 | Tauri 在隔离目录生成 117.69 MiB 的 Linux amd64 本机测试 deb，SHA-256 为 0fca5a07c5e486b883c24802e3fb33efe7632631a8e705d783e8bc6aa18fa22b。 | 解包后二进制与构建网关一致，桌面和 PDF 清单齐全。无项目 node_modules 的目录中引擎报告 0.4.9、未建库、正常退出，题库和备份通过。 | 未签名，未做系统安装。待同一解包目录真实识别。 |
| 2026-12-17 / Codex / AP8k 真实识别已通过 | 解包网关使用 gpt-6-luna low，观察到一个 --acp-engine 子进程。 | 识别 20907 ms，重放 2 ms，选页、答案 B、待审、备份、正常退出全部通过。采样 RSS 之和峰值 814.3 MiB。全量 2086 通过、28 跳过、0 失败。 | 全量测试同期运行，单样本不能证明加速。最初 3.5 秒定时取消未观察到引擎，改按临时目录出现后计时复测。 |
| 2026-12-17 / Codex / AP8l 运行中取消通过 | 初版新增探针因返回对象缺少字段收窄而未通过类型检查，已增加运行时断言。探针改为等待本批临时目录，再延迟 4 秒触发取消。 | 解包测试实测一个引擎子进程，取消接口 709 ms，原请求 E_TEXT_CANCELLED，回执 cancelled，备份中无待审题、选页未标完成、临时目录已删除，正常退出。 | 证明引擎运行期停止，不推断远端已生成文本。继续核对补丁和资源。 |
| 2026-12-17 / Codex / AP8m 本机验收完成 | 19 份增量文件，固定 AgentPools 0.2.0 和 SDK 0.4.9。工程门禁涵盖专项、强制类型、差异、桌面构建、全仓、Web、冻结安装、脚本类型、厂商扫描、网关构建、冒烟和 Rust。 | 478 专项通过，全仓 2086 通过、28 跳过、零失败，Rust 13 通过。最终版探针类型与离线复验通过。临时索引验证完整、增量补丁往返恢复成功，未改原索引。清除临时库和演练副本，未发现遗留工作进程或临时目录。 | 本地 rc/desktop-beta，未发布桌面端。下一步 AP9 测量启动成本并验证教材章节。 |
| 2026-12-17 / Codex / AP9a 已完成 | 模型选项缓存归属网关，同运行时与模型合并并发探测。成功保留 10 分钟，失败缩短至 5 秒。改供应商或退出时作废旧回执，关闭等待未决探针。 | 两项回归先失败，修复后含晚到供应商结果在内 28 项通过。Luna 两路同时读选项，SDK 客户端由 2 降至 1，单次总时长 1893 → 2356 ms，热读均不足 1 ms，无提示词。 | 降低重复启动次数，未证明冷启动加速。下一步分段实测及教材跨章隔离。 |
| 2026-12-17 / Codex / AP9b 已完成 | 同一工作槽在换章前释放会话，替换 MCP 地址与传输，章内纠错沿用当前会话。闭池等待会话切换，旧地址与晚到工具调用拒绝。 | 三项回归先失败。修复后 43 项专项 240 断言及强制类型通过，包括进程中断恢复和取消。 | 下一步让单工作槽连续导入两章合成材料并重开数据库。 |
| 2026-12-17 / Codex / AP9c 双章真实验证通过 | 新增 chapter-pair 模式，gpt-6-luna low、一个工作槽、两章合成日语材料。 | 30071 ms，发现工具 2 次、删除 2 次均 200，前章旧地址在后章开始时 404。两章词汇、语法、习题均就绪，学校与林檎分属各自章节。重开数据库后每章提交一次，不重发，18 断言通过。 | 当前仍通过 SDK 多轮工具会话运行。继续核对取消、故障及试卷分段耗时。 |
| 2026-12-17 / Codex / AP9d 教材取消复测通过 | 首次原生工具调用后取消，初测没有内容入库，回执仍为 pending。受控 1250 ms 延迟复现一秒等待不足，按锁定 SDK 中断时限改为五秒。晚到成功或静默仍不确认。 | 即时、延迟、静默和晚到成功 4 项通过。再次真实取消从触发到管线退出 165 ms，原请求确认，重开数据库为 settled、一次尝试，教材内容为零。 | 初测无原始回执时间，不能断定只有时限一个因素。继续确认端点收尾与工程门禁。 |
| 2026-12-17 / Codex / AP9e 端点收尾已复验 | 撤销教材任务时等待 SDK MCP 传输关闭，失败上报并保留现场。最初 14 项失败定位到提前连接，现已在工具注册后连接。 | 最终原生双章 35627 ms、18 断言通过，两次删除均 200。语法工具首次调用时取消，129 ms 后退出，重开确认零内容，6 断言通过。 | 等待完整门禁与解包试卷分段计时。 |
| 2026-12-17 / Codex / AP9f 专项门禁通过 | 扩展模型列表、章节作用域、模型取消、任务恢复、提交修复与失败隔离专项。 | 86 份测试文件 558 项、3670 断言通过，强制类型和 diff 检查通过。22 份文件相对 AP8 的增量及完整候选补丁已在隔离索引往返验证。 | 继续桌面构建、全量、冻结安装、离线和真实解包测试。 |
| 2026-12-17 / Codex / AP9g Linux 构建和解包通过 | 在独立目录生成未签名的 amd64 测试 deb，版本沿用候选 0.2.1，117.70 MiB，SHA-256 e45b78a591ca174df01bc07590a619347950cc73974546c00d84c3b383513f19。 | 包内网关与构建产物一致，桌面可执行文件及 PDF 清单齐全。无项目依赖目录下内置 SDK 0.4.9 握手正常，题库、备份和退出通过。 | 未安装到系统，待本机负载下降后对解包网关做分段测试。 |
| 2026-12-17 / Codex / AP9h 完整工程门禁通过 | 全仓 384 个文件 2093 项通过、28 项默认跳过、零失败，13214 断言。 | Web 构建在系统内存及 IO 高压后完成，冻结安装无变动，脚本类型、前端 SDK 扫描、独立网关构建及冒烟、Rust 13 项全部通过。 | 构建保留 Vite 体积警告，尚未做其他桌面平台实机验收。 |
| 2026-12-17 / Codex / AP9i 本机验收完成 | 在全仓门禁退出后运行 Linux 解包网关与 gpt-6-luna low 合成试卷。模型选项 3645 ms，独立引擎与会话 3314 ms，请求至终态 6006 ms，释放 542 ms。 | HTTP 共 13535 ms，回执重放 1 ms，只有一组计时，核对答案 B、待审、页组恢复、备份和退出。无本轮遗留进程和临时会话目录。 | 前两段约占 51%，仅单样本，不能推断稳定加速。候选仍在 rc/desktop-beta，未提交、推送或发布桌面包。 |
| 2026-12-17 / Codex / AP10a 限流保护通过 | 当 SDK 返回明确 429 或可归属本轮的限额终态时，同一教材停止新派发，挂起新章及纠错，已在途请求按原回执收尾。 | 修复前四项失败，五章样本多发 6 到 7 次。修复后本地 SDK 子进程与 SQLite 双槽回归 14 项通过。 | 无依据的供应商文本不作为限流证据，未确认请求保留 pending。继续长批次测试。 |
| 2026-12-17 / Codex / AP10b 长批次基线 | 新增受控 ACP 子进程，通过真实 SDK、MCP HTTP、章节事务和临时 SQLite 测量。 | 三槽 120 章每轮延迟 50 ms，共 3920 ms。500 章无延迟共 16086 ms。各用一条连接、每章一会话一次提交，旧端点全 404，重开零重发。500 章网关采样 RSS 峰值 323 MiB，子进程 74 MiB。 | SDK 的可选 sessionId 与严格可选属性声明不一致，已收窄适配位置。追加带持续等待测试，不等同于数小时真实网络。 |
| 2026-12-17 / Codex / AP10c 队列上限通过 | 按设置预取 PDF 切片，逐章准备图片，切换会话成功后删除上一章文件，取消等待未完成切片。用 Map 取代重复线性查找。 | 初测六份切片同时存在，修复后单槽容量 1/2 时上限 2/3，确认换章前仍能读取，22 项及强制类型检查通过。 | 补齐限流信号归属测试，测量连续 PDF 请求。 |
| 2026-12-17 / Codex / AP10d 持续等待及归属通过 | 新增同会话旧回合、异会话、SDK 重试中及本回合终止限流的区分测试。 | 驱动 12 项通过。受控 240 章 × 3 槽，每章等 3 秒，共 245124 ms，网关 RSS 初/中/峰/末为 204/218/244/228 MiB，子进程 52/58/63/60，重开库零重发。 | 未覆盖数小时的真实模型负载。 |
| 2026-12-17 / Codex / AP10e 提前取消的切片已回收 | 工作目录按原切片与备图结果校验文件对象，禁止覆盖同名文件。未交给模型时备图失败回收切片与已登记图片，已交付的仍等会话释放。 | 新回归先发现取消后文件仍在，修复后 13 项 PDF 测试通过，复制出的假文件对象被拒绝。 | 需在最终构建复测。 |
| 2026-12-17 / Codex / AP10f 验收脚本与文档已更新 | 新增同网关双页组真实探针，逐次核对进度、待审答案、回执重放与四阶段计时。同步运行时、架构与工程手册。 | 脚本类型和切片回收后的强制类型检查通过，临时索引核对 15 文件增量和完整补丁往返成功。 | 启动解包版连续请求和最终门禁核对。 |
| 2026-12-17 / Codex / AP10g 未签名包离线通过 | 在独立目录生成 Linux amd64 deb，解包核对内置网关与 PDF 清单，以独立脚本执行离线冒烟。 | 0.2.1，117.70 MiB，网关逐字节一致，SDK 0.4.9、25 项工具、测验、备份和退出均通过。 | 解包不覆盖系统安装、升级与签名。继续双页组实测。 |
| 2026-12-17 / Codex / AP10h 解包版连续识别通过 | 新网关两轮，各用 gpt-6-luna 连续识别第 2、3 页，独立授权、引擎、会话。备份逐轮两条完成、两道待审，重放 1–2 ms 未新增调用。 | 两轮首次→再次 HTTP 为 13314→9531、13358→9464 ms。四阶段按选项/建会话/请求/释放为 3037/2759/6947/548→0/2245/6743/533 和 3075/3375/6363/535→0/2279/6646/532 ms。各轮进程树 RSS 峰值 754.5、693.3 MiB，引擎并发峰值均 1。 | 约 50 ms 采样，累加 RSS 可能重复计共享页，与门禁同机运行。两组样本不足以保证持续加速或扩大并发。 |
| 2026-12-17 / Codex / AP10i 千章复验通过 | 在最终代码运行 1000 章、3 工作槽、无额外等待的受控文本流水线。 | 73712 ms，峰值 3，一条 SDK 连接，每章各开、请求、关闭一次。1000 个旧地址均 404，内容归属及数据库完整性通过，重开零重发。网关采样 RSS 242/327/342/326 MiB，子进程 54/68/69/68 MiB。 | 与全仓门禁在同一台机器运行，不作速度基准。尚未验证多小时实网。 |
| 2026-12-17 / Codex / AP10j 本机门禁通过 | 收尾时复跑含提前取消的完整专项。保留未签名 deb、日志与两份恢复补丁，清除解包副本和采样脚本。 | 专项 566 通过，全仓 2101 通过、28 跳过、0 失败，Rust 13 通过。类型、差异、桌面 release、Web、冻结安装、脚本类型、厂商扫描、sidecar 构建与离线冒烟均通过。未发现本轮遗留进程或临时任务目录。 | Web 构建仍有大分块提示。本地候选 rc/desktop-beta 未提交或发布。后续验证长时扫描件、断网及安装升级。 |
| 2026-12-17 / Codex / AP11a 智能导入校验通过 | 目录识别按需核对 PDF 文字、章节首页和物理页范围。启动前校验用户、文件与目录绑定，拒绝覆盖、指定旧教材和替换文件。 | 原接口两项失败，加入核对后受控目录模型配合真实 PDF 两项 33 断言通过。 | 无法核对的目录保留草稿，下一步接入桌面入口及任务验证。 |
| 2026-12-17 / Codex / AP11b 桌面入口通过 | 新 PDF 默认提供智能导入主操作，显示 AI 用量提示，保留专业流程。已核对的目录直接交给原后台任务，异常保留草稿、支持取消。目录和正文分别复用模型偏好。修复印刷结束页未换算。 | 原先缺入口的 3 项 DOM 测试失败，接通后 3 项 19 断言通过，含取消后晚到结果。 | 继续复测完整导入链路及失败保护。 |
| 2026-12-17 / Codex / AP11c 后台任务与重复导入保护通过 | 使用真实任务注册表、临时 SQLite 和受控模型验证物理页范围。智能目录请求和启动时均核对文件指纹，补充父子归属校验。 | 初测已入库后仍可再次发目录请求，修复后 9 项 99 断言通过。第 2–3 页和第 4 页分别提交，两章就绪，重复启动与识别均拦截。 | 复核手动纠正及最终工程门禁。 |
| 2026-12-17 / Codex / AP11d 手动接管与页码修正通过 | 印刷页在编辑完成时统一换算，手工整体平移同步更新结束页。识别和启动阶段锁住文件切换，参数无效时先提示，展示目录与正文模型。 | 原测试移动起页后结束页仍为 3，预期 5。修复后两套流程共 22 项 202 断言全部通过。 | 执行工程门禁和可视检查。 |
| 2026-12-17 / Codex / AP11e 布局复核通过 | 新教材选中后收起大文件卡片，显示已核对的文件状态、语种、模型及耗用提示。专业与智能入口并列，备用路径入口下移。 | 受控网关及文件选择器配合实际 React 弹窗与 WebKit，1200×830 下主按钮底边从第 933 像素移到 560。浅色入口、深色疑点提示和草稿均已核对，界面测试 13 项通过。 | 非 Tauri 安装包实机验收。复测最终布局与构建。 |
| 2026-12-17 / Codex / AP11f 文档已同步 | 用户指南、运行时、架构和工程手册记录智能与专业路径、核对范围、用量和恢复。 | 交互与 HTTP 回归已通过。首轮专项 572 通过，全仓输出 2107 通过、28 跳过、0 失败后外层命令退出 143，未按成功计。 | 正在单独复跑最终全仓测试和构建。 |
| 2026-12-17 / Codex / AP11g 小窗口复验 | 保存浅色文件页与深色草稿的 WebKit 验收截图到候选目录的 screens。 | 1024×720 下智能入口底边位于 553 像素，草稿确认按钮滚动后底边 706，三个操作的点击中心命中按钮，页面无横向溢出。 | 网关与文件选择器为受控测试，正文未调用外部模型。 |
| 2026-12-17 / Codex / AP11h 本机验收完成 | 保留用户原候选改动，23 文件增量与完整候选补丁经临时索引往返验证。已清理本轮预览环境。 | 单独复跑全仓退出 0，2107 通过、28 跳过、0 失败。专项 572 通过。最终版类型检查、差异、桌面 release、Web、冻结安装、脚本类型、厂商扫描、网关构建、离线冒烟、Rust 13 项均通过。 | 首轮外层退出 143 原因未确认，独立复跑未复现。Web 有大分块告警，未做真实模型整书、安装签名或发布。 |
| 2026-12-17 / Codex / AP11 教材传输联调 | tele_bot 在 Mini App 增加普通文件分片、同会话续传、SHA-256 校验及取消，保留 LexDistill 本地 PDF 500 MiB 上限。 | 本机 Chrome 移动视口经隔离网关上传 419 页、80,718,882 字节扫描本，77 片落盘校验一致。抽查第 35 页可渲染。26 MiB 断线恢复、1 GiB 合成文件半程续传、WebRTC 本机单片、移动回归与门禁通过。Codemode 曾单次解析失败，专项 5 轮和全量复跑通过。基于 tele_bot 704f3ab 的独立补丁也通过双端类型检查、13 项测试、构建和移动端续传复验。本机 Git 已排除本书和上传目录。 | 现有工作台尚未切版。未跑手机实网或整书模型，后续先验目录和一课，保留原件。 |
| 2026-12-17 / Codex / AP12a 教材归档 | 主工作区原件移动至 .local/textbooks，添加本地 Git 排除规则。 | 80,718,882 字节，前后 SHA-256 一致，旧位置不存在，未提交教材。 | 在隔离库验证日语扫描本的目录、课文边界及出题。 |
| 2026-12-17 / Codex / AP12b 自动目录 | 扫描本预检通过，自动窗口准备 7 页，使用 codex-native 的 gpt-6-luna low。 | 首响应 60 秒超时，HTTP 502 E_AGENT_FIRST_RESPONSE_TIMEOUT，网关退出后无残留任务文件，数据库完整性正常。人工检查目录在 15–17，第一课在 39–48。 | 单独验证指定范围并核对页码，不自动重发原请求。 |
| 2026-12-17 / Codex / AP12c 指定范围 | 只使用目录原图第 15–17 页重新识别。 | 仍在首个 60 秒预算触发 E_AGENT_FIRST_RESPONSE_TIMEOUT，已退出并清理，未产生目录。 | 通过专业入口单独验证 39–48 页，并查首响应事件是否可见。 |
| 2026-12-17 / Codex / AP12d 正文实测与修复 | 首次 36 秒的事务只有 611 字整理，结构化资产为零，含不符原书的人物，判定质量失败。正文池改为按课发图片块和可检索页文字，约束整理工具使用。 | 真实 PDF 事务样本隔离保留。新增两条测试先失败，修复后章节与混排专项 27 通过。 | 换空库验证同一课结构、原文与作答。 |
| 2026-12-17 / Codex / AP12e 目录时限 | 网页智能和专业入口传入当前首响应、停滞、总时限；网关统一校验并中断超时目录请求，文件上传也传递取消信号。 | 新增测试先出现无效设置仍返回 200，修复后目录、前端流程专项 33 通过。 | 同一组 3 页使用显式 165 秒首响应上限复验。 |
| 2026-12-17 / Codex / AP12f 真实扫描本回归 | 独立试验库目录 15–17 页，第一课 39–48 页，codex-native / gpt-6-luna low。 | 目录 95 秒，首次校验拒绝后同轮修正通过，102 项含 24 课、目录止于 17，含附录转复核。第一课 86 秒，38 词、8 条知识、1 篇对话、4 道 AI 题。答错 0、答对 100、另一种译文原生批改 100，三次重放均复用回执。测试脚本非 UUID 的提交被正确拒绝，修正后通过。 | 漏提专名、个别词、基本课文和原书习题，继续核查覆盖率与页码。没有写正式学习库。 |
| 2026-12-17 / Codex / AP12g 章节覆盖与误判 | 对照 24 个课号，印刷页加 17 后均落在对应首页。收紧正文提示，移除要求另读文件的冲突指令。 | 新库 127 秒，57 词、9 条知识、2 篇对话、2 组原题含 8 个小题。隔离库内用第 355 页两种正确答案回放第 47 页填空，两次均 0，提取键 100。发现称呼漏字、备选答案缺失、五空全对才得分。另一库重开无新模型请求，统计逐字节相同。 | 教材客观题需按题号关联独立答案页、支持逐空备选与不确定项复核。复核前不能把当前样本用于真实学情。 |
| 2026-12-17 / Codex / AP12h 本机门禁 | 目录与正文路径更新至教材流程手册，主工作区本地忽略目录保留实测报告和 24 课首页映射。 | 三份答案交叉评分仅对角线为 100。专项 82 通过，首轮全仓撞到新增断言的红灯状态，最终完整复跑 2111 通过、28 跳过、0 失败。类型、差异、Web 构建、冻结安装、脚本、厂商检查、网关构建及冒烟、Rust 13 项通过。4 个试验库完整且无外键错误。清理探针脚本，无任务切片残留。 | Web 大分块告警仍在。正文每活动章 PNG 合计上限 32 MiB。未全书入库或发布。下一步优先解决原书答案核对与误判，避免不可靠成绩写入正式学情。 |
| 2026-12-17 / Codex / AP13a 判分保护 | v013 为原书练习增加可空核对记录。带文件指纹的原书填空题在正式作答前核对，已确认答案逐空接受多个选项并按答对比例计分。 | 失败用例先复现未核对作答被写入。修正列映射和历史夹具后，迁移、判分与保护 21 项通过，原始答案和旧作答不重写。 | 接入独立答案页识别、定位与核实。 |
| 2026-12-17 / Codex / AP13b 答案定位 | 按教材归属、版本指纹、课号、题组及连续小题号校验，唯一目录答案起页仅作提示。确认事务拒绝覆盖，旧作答重试前复查。 | 新增测试先因缺少匹配模块失败，再通过 2 项、15 个断言，覆盖跨用户、错课、错组和缺号。 | 无可靠编号的题暂不计分。下一步验证单页模型识别与确认。 |
| 2026-12-17 / Codex / AP13c 真实单页识别 | 接入本机 PDF 指纹校验、单页预览、隔离识别与一次性确认。只发课号、题组和选中页。 | 全量类型检查通过。419 页原书第 355 文件页在 v12 隔离副本实跑 codex-native / gpt-6-luna / low，5 空与独立核对一致，两种正确答案均 100，旧答案 80，全错 0，重放未增写，旧 3 条记录和原始提取值保留。 | 仅第一课一个题组，手选页，未写正式学习库。下一步接入桌面核对入口及失败回归。 |
| 2026-12-17 / Codex / AP13d 桌面入口与防篡改 | 练习页复用模型选择，提供本地预览、显式发送、取消、逐空复核和确认后刷新。网关回归使用生成的双页 PDF 和受控会话。 | 修正 Input 组件的字符串回调。集成、边界和既有 DOM 共 11 项通过，覆盖错误文件、越界页、改页、跨用户、改答案、未同意和重放。 | 待新增桌面核对交互测试、重新检查类型并跑全门禁。 |
| 2026-12-17 / Codex / AP13e 桌面交互回归 | 新增 DOM 测试，覆盖待核对题、目录起页、两次显式授权、确认后作答和隐藏参考。 | DOM 与单页接口专项 4 项通过，48 断言。全量类型检查和 git diff --check 通过。 | DOM 使用受控响应，未启动安装版。下一步运行全仓、构建、sidecar 和 Rust 门禁。 |
| 2026-12-17 / Codex / AP13f 旧版画像兼容与重开核验 | 首轮全仓的 profile-goals 旧库夹具回退至 v2 时漏删 v13 列，修复夹具。新增旧作答拒绝继续批改的回归。 | 画像、迁移、判分、核对及边界 35 项通过。重开真实副本核对 AST、源文件 SHA-256、新成绩、旧三条作答及成绩完整行，SQLite 完整性与外键均通过。 | 下一步从头跑全仓门禁，保留首轮失败日志。 |
| 2026-12-17 / Codex / AP13g 相邻页反例 | 用独立副本和相同真实模型读取相邻答案页，保留原练习编号。 | 第 356 页含其他课同号题，返回 E_PRINTED_MATCH。无核对记录，作答和成绩仍各三条。 | 流程手册和本机报告已区分修复前后。下一步复放完整目录核对起页提示。 |
| 2026-12-17 / Codex / AP13h 完整目录复放 | 真实目录同时含答题用纸、模拟题解答、练习系列参考答案。排除答题纸，优先同组或同系列，歧义留空。 | 复放先得到空提示，补测试复现。修复后 35 项、406 断言通过。102 项按已核对偏移 +17 映射，内存库读取第一课原题后提示 PDF 第 355 页。 | 只提示起页，用户仍需确认实际页。上轮 2116 通过、28 跳过，目录修复后再跑全部门禁。 |
| 2026-12-17 / Codex / AP13i 最终本机门禁 | 本机 rc/desktop-beta 基线 b26514e。清理四个临时脚本，原件、报告、数据库和日志均在版本控制外。 | 类型、差异、全仓 2116 通过 / 28 跳过 / 0 失败，Web 构建、冻结安装、脚本类型、vendor、sidecar 构建及冒烟通过，Rust 13 通过。未发现本轮遗留进程。 | 跳过项涉及原生模型、音频、联网与窗体。Web 仍警告部分包超过 500 kB。未验证新安装包、整本逐课导入或多语题组。下一步扩大错页、跨页和漏题样本。 |
| 2026-12-17 / Codex / AP14a 异构版式基线 | 增加日英韩题组、命名标题、带点复合编号、错误章节及非连续小题测试。 | 旧版 9 组仅通过 1 组，确认题号截断、题型标识及序号解析存在版式依赖。 | 下一步统一解析原题与目录标识，未可靠匹配继续拒绝计分。 |
| 2026-12-17 / Codex / AP14b 标识与真实英文正文 | 文档模型按完整标识和连续原号匹配，提示保留组名和起号。取 Shantel Ivits 的 BC Reads Course Pack 2（eCampusOntario，CC BY 4.0）第 81–82 文件页进行隔离实测。 | 日英韩专项与网关 14 项通过。首次 Luna 无工具提交被拒，另起空库重试 33 秒保存四项练习，连续 2–8 题号保留，但未提取栏目标题。 | 题号缺失的表格暂缓判分。下一步支持无组名时人工指定栏目、最多相邻两页独立复核。 |
| 2026-12-17 / Codex / AP14c 跨页与缺标题 | 增加相邻两页核对，合计 10 MiB，页序、图像、首尾号码、栏目名和确认凭证绑定。仅题干缺失组名且原号连续时允许手动提供。 | 新增测试先出现 2 项失败，修正后共 15 项通过、105 个断言，包含第二页篡改、越界和禁止覆盖原题组。 | 下一步验证真实英文两页与缺页反例，并补充桌面入口。 |
| 2026-12-17 / Codex / AP14d 英语跨页实测与界面 | 桌面复用 Switch 与 Input，默认单页。原题缺标题时由用户补充，预览展示两页，作答和错题保留原序号。 | BC Reads 第 6 章手动指定 Word Skills，原生 GPT-6 Luna low 读取文件页 86–87，2–8 题逐项与书后答案一致，100 / 86 / 0 分，重放无重复。仅提供第 86 页时 E_PRINTED_MATCH，零成绩。界面与判分 22 项通过。 | 第一次实跑反馈还显示序号 1 和单页，已修改，下一步重开验证与跨版测试。 |
| 2026-12-17 / Codex / AP14e 跨版回放 | 重开英文副本复查反馈，复放日语目录。另制两页原创韩语 PDF，邻课同号与本课异号混排。 | 英文反馈明确原题 2、来源 86–87 页。日语 102 条目录仍提示第 355 页。韩语正文 22 秒实际导入，Luna 从三组中识别第 4 课第 2 组，三空逐项正确，100 / 67 / 0，重放无重复。类型和差异检查通过。 | 韩语为受控样本，日语仅本轮复放。下一步全仓门禁。 |
| 2026-12-17 / Codex / AP14f 复核说明 | 更新教材操作手册和下一项。英语样本为 Shantel Ivits 的 [BC Reads Course Pack 2](https://openlibrary-repo.ecampusontario.ca/jspui/bitstream/123456789/378/6/BC-Reads-Adult-Literacy-Fundamental-English-Course-Pack-2-1449774955.pdf)，CC BY 4.0，136 文件页，SHA-256 前 16 位 f232efdafd046c01。 | 真实扫描本、英文选页和原创韩语样本分开记录，正文和页图均未进仓。 | 本轮三种版式都参与过开发验证，不能用来估计未知教材成功率。下一步独立留出样本与漏题核查。 |
| 2026-12-17 / Codex / AP14g 本机门禁 | rc/desktop-beta 基线 b26514e，清理本轮探针和临时渲染文件。核查未发现本次候选工作区遗留任务，其他工作区进程未动。 | 类型、git diff --check、全仓 2127 通过 / 28 跳过 / 0 失败，Web 构建、冻结安装、脚本类型、供应商扫描、sidecar 构建与冒烟通过，Rust 13 通过。 | 仍有 Web 分包体积警告，跳过项、安装包和整本多教材连续导入未验证。不推算任意教材正确率。 |
| 2026-12-17 / Codex / AP15a | 教材模块增加 inventory_pages。按原页、类别和短原文核对暂存记录。文字层含替换字符时走页图，缺项可在已有模型重试预算内换会话补提。 | 新英文回归先红，四题只交两题曾返回成功。首轮全仓有三处旧测试未清点和一项独立超时失败。补齐测试协议并处理乱码后，bun run typecheck 通过，bun run test:all 为 2133 通过、28 跳过、0 失败。未改 Agentpools。 | 核实真实材料的遗漏与误拒。 |
| 2026-12-17 / Codex / AP15b | 新增[主动选材与命题示例](learning-source-examples.md)，用虚构小型资料库演示选材、证据、命题、讲解及拒答。 | 仅作训练和评估设计，没有联网采集、训练或发布。 | 用未参与提示词设计的独立来源进行盲测。 |
| 2026-12-17 / Codex / AP15c | 桌面候选版教材管线，单槽 codex-native / gpt-6-luna low，无 AI 补题。对四份私人资料的八页切片分轮复测。 | 试卷第 1 页一轮 18 题全选首项，仅 3 项与卷末一致。增加逐题依据与同位置异常提示后，另轮 18/18 与第 17 页一致，仍见题干拼写改动。主教材第 27–28 页一轮保存 4 个句型、6 组例句和会话，核对角色正确。这两次通过分别发生在迭代过程中，未按最终代码重新跑全组。 | 不从通过样本推断全书质量。选择题依据和异常分布检查可能误拒，不能替代独立答案核对。 |
| 2026-12-17 / Codex / AP15d | 独立选项页用 options 关联已提取题目，新增英文双页用例先红后绿。现有模型重试预算内缺项可保留草稿、换会话补交。 | 听力第 92、132 页和辅导第 29–31 页均尝试过一次补提，仍未完整。末次关闭重发，听力混入上题残句，辅导只提交整理材料，均明确拒绝保存。测试库已清理。未验证音频、试卷专用入口或自动目录识别。 | 独立核对清单，避免同一单元的异文被追加成多个待办。扫描页依赖模型读图，清单与内容同漏仍可能误通过。 |
| 2026-12-17 / Codex / AP15e | rc/desktop-beta 工作树，新增 PDF 清点回归 7 项。 | bun run typecheck、git diff --check 和 bun run test:all 通过，2134 通过、28 跳过、0 失败。另在内存验证西、韩、日、希腊、阿拉伯语短片段重叠及删除后的缺口。未构建安装包。 | 保留不确定结果，继续独立样本复核。 |
| 2026-12-17 / Codex / AP16a | 教材 MCP 新增 get_outline、search_content、read_pages、inspect_saved_content。只读本次 PDF，每章共 8 次查页、4 次搜索，每次搜索最多 12 页，重试共享预算。章外材料仅供参考，清单仍限本章。 | 新增测试先红后绿，覆盖扫描页、文字搜索、范围、预算、撤销和迟到页图。复用提交队列和已有短引用，不开放其他书、外部资料或文件系统。 | 进一步验证跨页答案的实际对应，不以读取成功推定对应正确。 |
| 2026-12-17 / Codex / AP16b | 清单回执区分接收和待写入。禁止同组混报已知项与新增项。仅对文字页支持唯一位置、同类同页的片段缩短，须补上已有缺口。例句组内可用独立完整行对应另一项。 | 主教材两页实跑首轮未成功，调整回执后，原生模型在补提时回看草稿并查页。按原页核对，发现 6 组问答之外还有 4 条重复单句，试用库经仓储事务删除重复项，保留 4 个句型、6 组问答和 1 篇会话。 | 独立完整行规则减少重复写入需求，不能保证所有重复都会被识别。 |
| 2026-12-17 / Codex / AP16c | 最终代码另起临时库，同一两页经 codex-native / gpt-6-luna low 实跑 59.5 秒。调用读页和草稿复核。 | 6 组问答、1 篇会话、0 条独立重复行，4 个句型清单对应 2 条语法记录。重开保持一致，完整性和外键检查通过。测试库已清理，没有覆盖试用库。 | 继续独立评估按知识点合并的忠实度。只测同书两页，未验证整书或跨书。 |
| 2026-12-17 / Codex / AP16d | 本地 Tauri 0.2.1 amd64 试用 deb，SHA-256 ab2ebb4f1ff01d5248896e679b1f9b86ffcb342cf0ce26c41a74ab0245a8d09f。未签名，未发布。 | 43 项专项通过。git diff --check、bun run typecheck 和 bun run test:all 通过，全仓 2141 通过、28 跳过、0 失败。解包后网关与构建字节一致，内置引擎 0.4.9、题库、备份和退出通过。隔离 Xvfb 与试用库副本中进入日语「教材精读」查看 4 条语法，并在「阅读理解」本地练习提交一题，判对并显示解析，关闭回收进程。 | 未做干净系统安装和其他平台验证。 |
| 2026-12-17 / Codex / AP17a | 远端 rc/desktop-beta 基线为 b26514e。候选包含学习、测验、教材和桌面交付变更。补充同书查阅范围说明。 | 上一轮本地门禁见 AP16d。GitHub 已公开 v0.2.1，本次仅分支 CI，不触发发布。 | 核对 CI 工作流与提交号。正式发布前另定版本并核对主分支最新许可证。 |
| 2026-12-17 / Codex / AP17b | rc/desktop-beta 的 e141ca9 已推送。[CI #10](https://github.com/yitom486/lexdistill/actions/runs/50084545405/job/154413912975) 完成且通过。 | Ubuntu 22.04，锁定安装、类型检查、厂商 SDK 扫描、Web 与网关构建、独立网关冒烟均通过。全仓 2141 通过、28 跳过、0 失败，Rust 13 通过。checkout@v4 的 Node.js 20 弃用警告未阻断本次验证。 | 未推送标签，未执行签名或跨平台发布。主分支 381f1b7 新增 LICENSE，下一版本需另行整合。 |
| 2026-12-17 / Codex / AP18a | v0.3.0 收录 AP17b 验证的候选变更及主分支 381f1b7 的许可证，更新版本、锁文件和发布说明。 | 上一公开版本为 v0.2.1，保留原版本和标签。 | 在 GitHub Actions 核对发布提交、平台安装包及更新签名。 |
| 2026-12-18 / Codex / AP18b | 主分支与标签 v0.3.0 同指 fe145a6。[主分支 CI #11](https://github.com/yitom486/lexdistill/actions/runs/50095038132) 首次取消测试异常，同一提交重跑通过，隔离本地复测 40 次均通过，未确定根因。 | [发布 #8](https://github.com/yitom486/lexdistill/actions/runs/50095035450) 验证通过。Windows 和 Linux 串行耗时 14 分 33 秒和 12 分钟，草稿内有四份安装包及四份签名。GitHub 未分配 macOS ARM64 运行器并取消任务，最终验签和更新清单生成未执行。 | 仅一次发布尝试，按用户要求不再重试。v0.2.1 仍为最新公开版。 |
| 2026-12-18 / Codex / AP19a | 发布默认调度 Windows、Linux，macOS 为可选手动构建，单独控制每个平台的写入。共用旧客户端更新入口只指向三平台完整版本。 | v0.3.0 本地只读验证命中主分支 fe145a6 的成功 CI，四个真实安装包的版本号、包名和签名通过。未发布。 | 保留当前草稿，使用 GitHub verify 复核。 |
| 2026-12-18 / Codex / AP19b | Bun、Rust 缓存及固定摘要 PDF 归档缓存。补齐当前版本锁文件和发版脚本检查。 | CI 判定、缓存、包名绑定和中断恢复测试先失败后通过，专项 17 项通过。全仓第一轮 2149 通过、28 跳过、0 失败，之后新增一项重传测试。额外 12 轮取消测试通过，未复现原失败，保留原断言。 | 继续观察取消错误；补发、签名和旧版更新入口需真机验证。 |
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

### 当前 MCP 工具范围

[网关](../apps/gateway/src/transport/tools/register-tools.ts) 注册 32 个常驻工具。默认主聊通过 4 个 MCP 入口按需查找和使用下列 27 个工具。关闭 Code Mode 时保留 3 个入口。题目导师与词汇讲解继续使用独立的固定集合。详情见[主聊工具与执行回执](agent-runtime.md#主聊工具与执行回执)。

| 范围 | 工具 |
| --- | --- |
| 主聊读取（11） | learning.content、learning.plan、learning.curriculum、learning.library、dictionary.lookup、flashcards.drafts_list、mistakes.list、flashcards.due、flashcards.render、learning.encounters、vocabulary.learning.context |
| 按回合授权（16） | learning.assess、learning.check_cloze、learning.news、learning.progress、learning.complete_step、mistakes.resolve、vocabulary.learning.submit、flashcards.review、flashcards.collect、flashcards.anki_push、flashcards.apkg_analyze、flashcards.draft_propose、flashcards.draft_accept、flashcards.draft_dismiss、ui.navigate、ui.present |
| 专用入口（5） | learning.submit_grade、library.propose_toc、tutor_current_question、tutor_read_material、tutor_lookup_word |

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
