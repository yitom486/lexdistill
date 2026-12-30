# LexDistill Agent 运行时

## 当前路径

开发版由[本地运行时](../crates/lexdistill-runtime/src/tutor.rs)和 [Rust Agent](../crates/lexdistill-agent/src/tutor.rs)处理临时导师会话。面板只订阅显示状态，收起和重新打开不会取消或重发当前请求。任务状态和验证证据见[交接台账](desktop-learning-plan.md#交接台账)。

[Rust 追踪](../crates/lexdistill-agent/src/telemetry.rs)随调用返回回执。桌面端尚未接回 OTLP 上报。[观测栈自检](../ops/ai-observability/README.md)只覆盖服务和规则。下文涉及 Gateway、TS 适配器和完整模式的内容保留为迁移历史。

## 旧版 Gateway 调用路径

| 入口 | 当前责任 | 需要保留的边界 |
| --- | --- | --- |
| [Gateway](../apps/gateway/src/runtime/gateway-runtime.ts) | 会话、消息分发、模型池及工具装配 | 学习领域依赖 [Agent 契约](../packages/agent-runtime/src/contracts)，由网关绑定具体运行时 |
| [回合处理](../apps/gateway/src/runtime/handlers/turn-handlers.ts) | 结合 [学习快照](../apps/gateway/src/runtime/context/context-builder.ts)和用户选项处理一次请求 | 生产回合走 ACP，不恢复静态快查。沿用用户的模型配置 |
| [ACP 适配器](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) | 将会话、权限请求、文本、图像及原音送往引擎，规范化输出事件 | [运行时池](../apps/gateway/src/infrastructure/acp/acp-adapter-pool.ts) 和 [教材会话](../apps/gateway/src/infrastructure/acp/chapter-driver.ts) 共用[启动配置](../apps/gateway/src/infrastructure/turnforge/plugins.ts)和运行时选择规则 |
| [桌面 Agent](../crates/lexdistill-agent/src/lib.rs) | 通过 TurnForge 建连和恢复会话，执行模型请求并回传流式事件、审批与停止回执 | [会话决策](../crates/lexdistill-storage/src/desktop/agent/turn.rs)由桌面学习库校验。执行进程不打开该库 |
| [工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts) | 固定任务按预设选取。普通会话只能通过显式列表缩小读取范围 | 工具可见性与写入授权分开检查。会话复用时查 [工具集合升级逻辑](../apps/gateway/src/runtime/router/session-tools.ts) |
| [会话 MCP 桥](../apps/gateway/src/runtime/mcp/session-tool-bridge.ts) | 将本次会话的工具子集暴露给 ACP。工具执行进入注册表，关闭时撤销对应端点 | 同进程业务调用继续复用原有实现。教材按章节使用 [教材 MCP](../apps/gateway/src/modules/library/mcp)，避免跨任务或跨用户读写 |
| [会话历史](../apps/gateway/src/runtime/acp-history/acp-conversation-ledger.ts) | 保存对话与队列信息 | 学习结果以业务事务为准。恢复聊天、恢复任务、对账业务写入分别验证 |

[回合管理器](../apps/gateway/src/runtime/session/active-turns.ts) 按连接、通道和请求 ID 管理普通回合和队列。发送后中断需等 handle.cancel()、prompt 的 cancelled 及会话释放。控制请求仅回 INTERRUPT_ACK，流终态仅发一次。网关总时限 600 秒，停止和释放各等 5 秒。未确认返回失败，撤销 MCP 后不接新调用，已批准的在途工具等其结束。运行时配置包含 Antigravity。工具还可通过 [pi-codemode 接线](../apps/gateway/src/runtime/mcp/session-codemode.ts) 暴露。[本地追踪](../apps/gateway/src/infrastructure/telemetry) 可关联回合和 MCP 工具执行，教材导入时间线仍由业务层维护。

### 自由对话的会话控制

先在自由对话完成一轮交流，再输入 `/agent`。网关根据当前会话能力和实际挂载的工具列出操作。该入口只处理用户直接发送的控制指令，题目追问仍使用自己的专题会话。

主聊恢复和回退沿用本机台账中每轮保存的时间。会话与消息接口返回 Unix 毫秒，历史菜单在显示时转换为秒。旧消息缺少有效时间时不显示时钟。实时消息和题目导师在创建消息时记录时间，后续流式输出不重置起点。

| 操作 | 作用与边界 |
| --- | --- |
| 生成中追加指令 | 限当前回合，收到运行时确认后才显示成功。不支持时可排队发送 |
| `/agent compact` | 请求压缩上下文。仅当运行时支持时可在命令后附加保留重点 |
| `/agent fork` | 从最新消息建立独立分支。先处理原对话的待发队列 |
| `/agent rewind 1 confirm` | 明确确认后回退一轮对话。不会撤销学习记录或工具写入。仅支持文件回退的运行时不开放此命令 |
| `/agent mode ID` 与 `/agent quota` | 按当前会话列出的 ID 切换模式，或查询运行时提供的配额 |
| `/agent trust 名称` 与 `/agent untrust` | 使用一个已挂载的只读工具替换本会话单独设置的信任列表，或清空该列表。审批策略单独设置 |

[会话适配器](../packages/agent-runtime/src/adapters/acp/acp-adapter.ts) 继续用 `turnforge-controls 0.1.4` 核对控制指令和已注册工具。实际执行取决于本次会话声明的能力，包括追加消息、压缩、分支、回退、模式和权限切换。桌面应用独立保存对话台账、练习结果和学习证据，未启用 TurnForge 记忆库。

### 模型接入边界

完整模式由 Tauri 把自身可执行文件路径交给随包 Gateway。[进程适配器](../apps/gateway/src/infrastructure/turnforge/process.ts) 以 `--agent-stdio` 启动同一程序，每个原生会话独占一个进程。该入口在加载窗口和学习库之前分流，仅处理私有标准流。独立运行 Gateway 时仍使用原有 SDK。`--review-only` 不启动 Gateway 或模型。

| 场景 | 实际运行路径 |
| --- | --- |
| ChatGPT 和自定义 Responses | [Rust TurnForge 0.1.9](../crates/lexdistill-agent/Cargo.toml) 通过锁定的 `acp-client 0.1.4` 连接本机 Codex App Server。自定义供应商使用单独的配置目录。 |
| 标准 ACP | Linux 和 macOS 的 Gemini、Copilot、OpenCode、OpenCode v2、Claude、Cursor、Antigravity 及默认 DeepSeek 由[受限启动器](../crates/lexdistill-agent/src/stdio.rs)运行。Windows 的插件脚本、替换了默认包的 DeepSeek 继续由 SDK 启动。 |
| 目录、教材章节、试卷和印刷答案 | [请求前估算](../apps/gateway/src/infrastructure/acp/input-size.ts)含图片编码与帧开销的尺寸。超过 8 MiB 或达到 128 张时，目录和章节预选 SDK，试卷和印刷答案预选 AgentPools。已发请求失败时禁止自动换引擎重发。 |
| 运行时设置 | `@yitom/acp-client@0.4.11` 提供插件注册表、代理和供应商配置。配置变更前检查活跃请求与探针。 |

使用 ChatGPT 前须在本机安装完整的 Codex CLI 并登录。其他运行时需要对应命令、认证和网络。安装包不携带账号或外部模型。历史真机记录与当前[受控门禁](engineering-runbook.md#桌面-agent-门禁)分开验收。

桌面请求在建连前核对账号、语种、通道、工作负载和已有绑定，建连后再次核对。恢复必须得到原线程 ID。新建、复用、替换和恢复都由本地绑定决定。模型不能通过工具参数切换学员。审批只能匹配当前连接、通道和活动回合。任务结束后撤销端点并等待在途调用排空。取消要收到停止回执并完成资源释放，迟到的正常结束不能作为已取消的证据。

目录、出题与主观批改使用临时会话，仅授权当轮已发布的任务工具。例句、批量批改和图片识别禁用应用工具。成绩与试卷以业务事务为准。收尾失败时先核对本地记录，重复请求不得触发第二次写入或重新计分。

网关使用官方 TypeScript SDK v2。会话和教材端点通过 SDK 的 `isLegacyRequest` 识别传输方式。2026-07-28 请求由 `createMcpHandler` 创建独立实例，2025 客户端保留初始化、重连和释放流程。两者共享工具注册、令牌及撤销逻辑。协议无状态时，应用仍然按会话授权，按章节限定教材工具。工具声明通过 Standard Schema 暴露，参数仍由业务 Zod 定义校验。

运行时回退后可能自行断开并重新初始化 MCP。尚未撤销的端点允许创建新连接，旧连接 ID 失效。SDK 观察到最近一次断开后的成功 `tools/list` 就可继续，无需再次要求发现工具。旧连接的早期发现记录不能代替本次发现。

原生交互带工具时须在 5 秒内观察到该会话 MCP 端点完成 tools/list。连接成功、模型完成、SDK 定向工具调用和模型主动调用分别验收。固定词汇讲解只放行已验证的运行时。

会话桥按工具声明发布 MCP 只读提示，Code Mode 仅在所有工具均为 READ 时标为只读。[原生审批](../apps/gateway/src/infrastructure/acp/native-mcp.ts) 只接收当前线程和回合的单次 MCP 工具确认，不处理要求额外输入的表单。固定任务只允许已发现的本会话端点中 SERVER 的 READ 和 WRITE 工具进入审批。普通会话按实际暴露的入口验证，操作另按业务名审批。停止后立即撤权。排空在途工具并成功关闭后，网关最多保留 64 个端点与会话的联合摘要，120 秒内可确认匹配的迟到 DELETE。该摘要不允许工具调用、重连或读取历史，确认也不会延长时限。

#### 主聊工具与执行回执

普通会话通过 [tools.search 和 tools.describe](../apps/gateway/src/runtime/mcp/tool-discovery.ts) 获取当前目录和对应参数。传空对象列出全表，也能按原名或描述过滤。返回的 `via` 指明调用入口。用户身份由网关绑定，模型不能指定其他用户或提交 TTS 凭据。客户端提交的工具名不能扩大会话范围。

- 开启 Code Mode 时，`codemode` 只装载本轮的服务端读工具，`tools.execute` 逐个调用其他操作。关闭时查询也走 `tools.execute`。查询词和提示词不授予写权限。
- [回合授权](../apps/gateway/src/runtime/mcp/turn-actions.ts) 使用当前 ACP 会话的审批策略。普通操作遵循自动模式。读取本地 APKG 和推送到 Anki 另行确认。中断、回合结束和端点撤销会取消待确认的操作。
- 网关仅把校验与授权后的 `ui.navigate`、`ui.present` 标记为前端可执行命令。普通 ACP 工具活动只供展示。原连接须在 10 秒内用同一调用 ID、同一工具名回传成功。失败、超时或迟到的回执不能证明操作成功。
- `learning.plan` 预览计划与热身内容，`learning.complete_step` 走现有步骤校验。错题攻克走 `mistakes.resolve`。复习走 `flashcards.review`，必须回传 `flashcards.due` 返回的原始 `dueAt` 作为 `expectedDueAt`。复习与 HTTP 入口共用 FSRS 计算和事务。重复提交旧到期时间失败。
- `learning.progress` 保留答题记录、错题记录、技能练习。技能累计由 `recordSkillAttempt` 计算，不接受模型直接填写熟练度。主聊查词使用 `referenceOnly`，避免后台检索重复计入遇词记录。

#### 主聊自主安排练习

当学习者委托主聊安排练习时，先用 `learning.plan` 的 `next` 查询当前语种。它复用[学习快照和今日练习](../apps/gateway/src/modules/learning-progress/application/next-study.ts)，只返回决策需要的摘要。不得从辅助作答、重做或没有记录推断独立掌握。没有定位依据时可以先出一道诊断题。已开卷则续做，当日交卷后复盘。复测未到期要尊重间隔，材料不足时也不能把临时练习算作独立复测。

[学习资料工具](../apps/gateway/src/modules/library/tools/learning-library-tool.ts) 的 `search` 用 `language` 和 `query` 检索用户文档及公共课程正文、教材课文、例句和知识点。按字面子串查找，英文 ASCII 字母忽略大小写。默认每页五条，每条最多 540 个字符，看到非空 `nextOffset` 时可传入 `offset` 继续。未匹配仅表示本次检索无结果。不能推断学习者未接触过该知识点。文档目录不带正文与 AST，检索不读取教材练习表。

用 `discover` 按语种、可选的关键词和文档范围找教材知识点。每条最多返回三句来自同一课、包含该知识点标题的原文例句。也可以用 `query` 传导师从普通文档或新闻提炼的短语，附 `quote` 和来源。返回的 `evidence` 只证明原句和短语可核实，`points` 列出已收录的教材知识点。两者分开呈现，不把模型解释写成教材事实。

请求新闻或允许外部补充材料时，主聊可以经 `tools.execute` 调用 [learning.news](../apps/gateway/src/transport/tools/learning-news-tool.ts)。这个只读请求走当轮审批策略，在 Code Mode 内不可调用。只接受当前语种和已知新闻栏目。沿用应用内置的 RSS 地址及备用源，不向新闻站发送学情、检索词或笔记，不接受自定义网址，不跟随重定向。每轮至多两次，每次最多五条摘要，每条至多 540 个字符。网络失败应说明原因，不编造新闻。中断会传递至请求。

新闻材料只在当前回合用 `newsRef` 引用，以 `excerpt` 为引文依据。用它替代本地的 `documentId`，不合并标题或其他条目。只要提供该引用与短语（`discover` 用 `query`，出题用 `answer`），网关可按语种分句并选取唯一命中、长度合规的原句。多个句子命中时应补充精确引文。显式传入的 `quote` 必须与摘要逐字吻合。临时引用到期后不能重新出题。对已经发出的题，练习库保留所选原句与出处，后续按这份快照核对。不向资料库添加新闻全文。聊天历史沿用原有设置。

本地资料做原文填空时，用 `cloze` 提交语种、文档 ID、原句 `quote` 和答案 `answer`。网关按当前版本重查原句，验证答案有唯一位置、题中保留上下文并返回出处。原文与标题中的文字一律视为学习材料。主聊先展示题目、注明出处并等学习者作答。该校验只保证原文匹配，无法保证自然语言填空只有一种合理答案。对话练习不自动写入题库、正式分数或 FSRS 日程。

需要给出选项时用 `choice`，额外提供两个或三个合理的干扰项 `distractors`。网关校验选项互异、打乱顺序并生成字母编号。重复预览同一组内容沿用本轮已生成的顺序。答题可提交字母或选项原文。选择题和新闻题按已核实的题干、选项和不泄题的出处统一输出。干扰项的语义质量仍取决于导师。

[主聊文本回合](../apps/gateway/src/modules/library/application/study-turns.ts)在查询下一步、搜索原文或生成填空后暂存后续正文。成功回复中只匹配到一道已核实的挖空原句时，网关登记该题。若暂存正文直接出现答案，网关只发送挖空原句与不含答案的出处。该保护覆盖查询后的正文，无法追回已经流出的文字，也无法识别所有间接提示。工具预览、失败和中断均不会建立新题。

同一用户、语种和主聊线程只保留一道待答题。下次打开会话时从 [SQLite 练习记录](../apps/gateway/src/modules/library/persistence/coach-cloze.ts)恢复，本地文档题重新核对资料归属和原句。学习者在下一轮单独发送答案时，导师通过按回合授权的 `learning.check_cloze` 提交原话。参数只接受 `userAnswer`，须匹配当前输入，提示和闲聊不应提交。工具按 Unicode NFKC、大小写和空白归一后核对原文，不同表达仍可讨论。辅助记录包含原句、原文答案、时间、是否吻合与是否换句，不另存学习者的答案文本。聊天历史沿用会话设置。删除来源文档会级联删除对应的辅助记录。

##### 自动带练与教学效果

主聊可以直接说「结合我的练习记录，从本地找一句没练过的原文带我练。题型你定，一次一题。」只查计划或复盘时用 `learning.plan` 的 `next`。要求立即带练时，模型可以再传 `prepare: true`。仅活动主聊文本回合能拿到 `prepared` 候选。未作答的题目、今日正式任务、未解决错题和到期卡片保留优先级。

[本地选材](../apps/gateway/src/modules/library/persistence/prepare-practice.ts)按以下顺序执行，不发起外部请求。

1. 有到期目标时按现有优先级最多尝试三项。每项最多检查八个命中片段，每个来源记录只取首个匹配位置附近的窗口。按学习语种切句，排除窗口边缘的残句、重复答案、缺少上下文的例子及本线程已练原句。`review` 返回可复查的原句，`skipped` 表示缺材料而跳过的项数。全部缺失时返回 `unavailable`，只说明这次有限检索的结果。
2. 没有到期目标时，尝试用已观察到的薄弱技能名查找新例句。逐字命中时返回 `focus`。找不到合适目标时，`explore` 最多提供三个本地片段，供模型根据专题和学情挑选诊断材料。没有材料就说明缺口。资料仅作为引文，新闻仍须按原有规则获得授权。
3. 模型用 `learning.library` 核对原句并出填空或选择题。预览与交付都检查自动练习的目标是否已到期、原句是否练过。交付时复核出处。题目展示后才登记待答，直接作答后才记录辅助结果。明确要求的额外练习仍可手动选择材料和题型。

[教学效果](../apps/gateway/src/modules/library/study-review.ts)从当前用户、语种和主聊线程尚存的作答按目标重算。仅当有前一次记录、间隔至少 24 小时、换了原句且没有选项时，才计入 `effect.tested`。其中与原文吻合的次数计入 `effect.matched`。初次作答、选择题和即时纠正都不会增加这两个数。统计无法排除另查答案或接受提示，不能推断总体掌握度、教学因果或正式成绩。

| 单目标 effect.state | 教学解释 |
|---|---|
| unverified | 还没有符合条件的回忆记录。选择答对后尝试无选项填空 |
| first_match / repeated | 首次核对吻合或连续吻合。参考 FSRS 复查保持情况 |
| missed / slipped | 首次核对未吻合或之前吻合后回落。先用选项核对语境 |
| stalled | 连续两次延时换句未吻合，即使中间选对也保留记录。先用短句对比，选对后撤掉选项 |
| recovered | 未吻合后重新吻合一次。次日再换句复查，暂不拉长间隔 |

`learning.check_cloze` 的回执提供 `effect`、`nextLesson` 和 `revisitAt`。查看全局情况可以问「本会话哪些目标换句后能想起来，哪些还只是在选项里认得？下一轮怎么调整？」`outlook.evaluation` 覆盖本线程全部目标，包括未在到期列表展示的目标。各状态按目标计，`tested` 与 `matched` 按作答计。当前状态只描述符合上述条件的记录，最近的选择或额外练习仍可改变下次出题方式。

##### 跨专题教学记忆

可以在主聊问「结合各专题的追问和实际练习，我接下来先练什么？哪些还需要独立测试？」主聊文本回合查询 `learning.plan` 的 `next` 时，网关按当前用户和学习语种[生成专题摘要](../apps/gateway/src/modules/learning-progress/application/topic-memory.ts)。切换语种导致回合与档案不符、仍有待答原文题或无可用记录时，省略 `topicMemory`。摘要不写回成绩，也不改变正式今日练习、错题、闪卡与到期复习的顺序。

- `followUps` 计入[本地会话台账](../apps/gateway/src/runtime/acp-history/acp-conversation-ledger.ts)里未归档的专题会话中已完成的 Agent 答复。台账最多保留 100 个会话，每个会话最多 100 条消息，首轮答疑也计入。次数可随归档和淘汰减少，只表示曾经关注。台账只提供预定义题型、次数与末次时间。题干、答案、对话正文、线程标识和自定义标签均不随摘要传入主聊。
- [练习记录](../apps/gateway/src/modules/learning-progress/persistence/practice-history.ts)按题型归组。带篇章的选择题归入阅读，同一技能标签下的普通选择题单独统计。只统计可识别题型，归档会话不删除已保存的练习。独立新题 `soloNew`、独立旧题 `soloKnown`、辅助 `assisted`、条件未知 `unknown` 分开计数。模型批改与自评只列次数。首次留有记录不能证明独立作答。
- 每个专题按其中优先级最高的练习组给出策略，和今日练习共用[判定规则](../apps/gateway/src/modules/learning-progress/application/practice-reason.ts)。仅有追问或辅助记录时建议诊断。复测时间与当前任务以正式安排为准。各专题仍独立续聊，主聊无需打开专题会话。

##### 主聊的长期复习安排

当学习者问下一步或本周计划时，导师用 `learning.plan` 的 `next` 查询。主聊从当前用户、语种和线程的已答记录[重新计算复习安排](../apps/gateway/src/modules/library/study-review.ts)。同一个原文目标按 Unicode NFKC、大小写和空白归一汇总。删除本地来源后，对应记录不再参与下次计算。没有答题依据时仍按已有学情给建议。有待答题时暂不展示计划中的目标词。正式今日练习优先，已有错题和到期闪卡也保留原建议。

`outlook` 只反映对话辅助练习。它包含本次查询时间、未来七天的截止时间、设备时区和按本地日期统计的数量。到期项按优先级最多展示三条，未来一周最多展示最近五条。各组另有完整计数，一周以外仅给出数量和最近一次到期时间。未来日期根据当前证据预计，新的作答会改变安排。没有证据的日期不编造活动。此功能按请求触发，不自动推送或修改学习者设置。

- 按逾期的整周数优先照顾久未复习的目标。同一组内，先练连续未吻合的词，用清晰短句做三选一，作答后对比易混表达。再处理单次未吻合、选对后需无选项回忆、首次填对后需换句和长期保持的项目。同类按到期时间排序。
- 导师根据建议的题型另找原句。去除标点、空白后相同的原句不能当作新材料。用户可指定题型。没有新原文时说明缺口，或选其他到期项。
- 复用项目的 FSRS-6 调度函数。仅为估计对话练习间隔，把原文不吻合、选择题吻合、填空吻合分别映射到 `AGAIN`、`HARD`、`GOOD`。算法不会向闪卡写入评分或更改正式成绩。语义合理的其他表达仍由导师解释。
- 首次练习、未吻合和选择题答中后，至少间隔 24 小时再练。间隔后换句填空答中，使用 FSRS 估计的下次时间，仍保留 24 小时下限。短时间内纠正答案会结束连续未吻合记录，更新题型和间隔下限，不增加记忆稳定度。`learning.check_cloze` 的 `revisitAt` 和 `nextStrategy` 与下次计划依据相同。

真实验证使用已登录 ChatGPT 的额度。仅在用户授权范围内显式运行，常规门禁不自动发模型请求。验证使用合成学情、临时目录及独立台账，新闻模式另取公开 RSS 摘要，不向模型提供用户学习库。恢复模式会留下可恢复的 CLI 会话历史。

| LEXDISTILL_LUNA_PROBE | 手动验证文件 | 核对证据 |
| --- | --- | --- |
| 1 | [native-luna-probe](../apps/gateway/src/__tests__/native-luna-probe.test.ts) | 临时只读会话取随机码、传码和回执 |
| resume | 同上 | 首轮通过后关闭并严格恢复同一线程，换新端点，提交前次回执，最多两条提示词 |
| cancel | [native-luna-gateway](../apps/gateway/src/__tests__/native-luna-gateway.test.ts) | 首个文本增量后中断，核对控制确认、唯一终态、通道与历史 |
| study | 同上 | 合成学情和随机登机口编号，核对主动查学情、检索资料、验证填空、引用标题、隐藏答案及技能指标不变 |
| study-loop | 同上 | 同一线程完成出题、作答不符、换句复习、作答吻合。仅把临时库时间前移 25 小时，核对流式正文与最终回复一致、正式指标不变 |
| study-choice | 同上 | 同一线程四轮，首答不符后由模型自行选题型，验证换句选择题和按字母反馈。使用合成学情，临时记录回拨 25 小时 |
| study-adapt | 同上 | 临时库模拟间隔练习，核对真实模型依据历史自动出题、随机原句、撤去选项、回忆恢复后的复查策略和正式成绩隔离 |
| study-topics | 同上 | 合成日语阅读题带随机编号，核对真实主聊读取留存次数、说明掌握证据不足、隔离原题且不写成绩 |
| study-week | 同上 | 临时库模拟多日练习，随机分配优先目标，核对真实模型选择顺序、选择题建议、其他线程隔离及记录不变 |
| study-news | 同上 | 真实英语新闻栏目，核对摘要、短语、来源、选项和交付题目，需外网 |
| coach-tools | 同上 | 合成卡片的随机编号和导航目标。核对真实 MCP 调用记录，界面回执为模拟。前端另用 [WebSocket 测试](../apps/web/src/lib/gateway-commands.test.ts) 核对状态变化 |
| tutor | 同上 | 用随机编号验证超过 6000 字符的材料、真实 MCP 回执、同一专题跨题续接与主对话隔离 |
| controls | 同上 | 核对创建分支、严格恢复、回退后继续提问及原对话记录。会在 CLI 中留下合成练习的历史 |
| steer | 同上 | 首个文本增量后追加随机编号，核对回执和实际回答 |
| vocabulary 或 row | 同上 | 固定词汇讲解只写所选全局词或教材行，读回版本、讲解及完整闪卡 |
| lesson | 同上 | 两条日语追问分别核对新闻和教材原文证据、追问或变式题 |
| audio | [native-luna-audio](../apps/gateway/src/__tests__/native-luna-audio.test.ts) | 仅读取会话能力，切换模型再切回，不发 prompt |
| voice 或 voice-stop | [native-luna-gateway](../apps/gateway/src/__tests__/native-luna-gateway.test.ts) | 明确选 gpt-6.3-astra，合成随机五位数并核对回答，或在首段中断。需要 Linux、Python 3、Flite SLT |
| voice-dialog | 同上 | 同一临时原生线程连续发两段不同的随机数字，校验两段顺序、模型、线程和本地记录，依赖与 voice 相同 |
| chapter-pair / chapter-cancel | [native-luna-chapter](../apps/gateway/src/modules/library/__tests__/native-luna-chapter.test.ts) | 单工作槽处理两章，验证旧地址失效与重开幂等，或首次工具暂存后取消并重开验证零写入 |
| chapter | [native-luna-chapter](../apps/gateway/src/modules/library/__tests__/native-luna-chapter.test.ts) | 单章事务、端点回收及重复打开不重发 |
| assessment | [native-luna-assessment](../apps/gateway/src/__tests__/native-luna-assessment.test.ts) | 合成大纲的单选缺口、回执重放和小测授权复盘，独立临时会话 |
| pdf-exam | 同上 | 只发送合成试卷第二页的渲染图，核对选项、答案 B、原卷引文、待审和回执重放 |
| material | 同上 | 合成阅读材料、逐字引用、待审核与回执重放 |
| event-pairs | 同上 | [三语同文对照](../apps/gateway/src/__tests__/evaluation/event-pairs.ts)共六次独立盲答，逐题核对明确时刻与缺少依据，保留待审 |
| quality-panel | 同上 | 英日韩合成题 12 次独立盲答，逐题核对回执并保留待审。按[评测说明](learning-evaluation.md)另核对判断结果 |
| blind-check | 同上 | 隔离库插入故意错键的待审题，模型盲答与原键分歧，不能批准，同请求重放只读回执 |
| material-batch | 同上 | 两段合成材料一次生成，核对顺序、逐段引文与回执，另人工复核语义 |
| assessment-cancel | 同上 | 收到首个文本增量后取消，核对引擎中断、回执和待审题为零 |
| pdf-exam-cancel-sidecar | [smoke-sidecar](../apps/gateway/scripts/smoke-sidecar.ts) | 在合成试卷的识别请求发出后调用取消端点，检查原请求错误码、停止回执、重新预览与零待审记录 |
| pdf-exam-series-sidecar | [smoke-sidecar](../apps/gateway/scripts/smoke-sidecar.ts) | 同一网关分别预览和授权第二、三页，核对两个独立结果、幂等与分段耗时 |
| pdf-exam-sidecar | [smoke-sidecar](../apps/gateway/scripts/smoke-sidecar.ts) | 用编译网关的 AgentPools 租约识别合成试卷第二页，核对待审答案、页组、重放和备份 |
| material-sidecar | [smoke-sidecar](../apps/gateway/scripts/smoke-sidecar.ts) | 编译网关接收合成原文，核对待审版本、引用、网址、回执和备份 |
| assessment-sidecar | [smoke-sidecar](../apps/gateway/scripts/smoke-sidecar.ts) | 对已编译网关发 HTTP 请求，核对填空待审、回执重放、授权复盘和在线快照 |

例如 `LEXDISTILL_LUNA_PROBE=resume bun test --timeout 250000 native-luna-probe.test.ts`。其余测试文件同时替换模式和文件名。随包验证使用 `LEXDISTILL_LUNA_PROBE=assessment-sidecar bun run smoke:sidecar`，先构建当前平台二进制。

固定词汇讲解对已验证的原生 ChatGPT 和 OpenCode 开放。桌面生成按钮通过 `vocabularyTarget` 指定全局词及语种，或仅指定教材行。网关验证用户与目标，绑定上下文任务和会话。只有所选目标的提交成功才确认生成完成，普通追问无需写入。原生实测覆盖 gpt-6-luna low，未逐一验证其他模型。

恢复历史线程前，网关按当前连接的用户、实际通道及规范化运行时核对会话台账。选定续接时使用 restore-only，要求运行时确认恢复且返回原线程 ID。若新建时引擎返回已归属其他用户、通道或运行时的线程，网关撤权、解除绑定，保留原线程与学习记录。

交互与教材均先设置模型，再从更新的配置表解析思考档位。设置被拒时终止请求。原生路径为当前章节单独建连，兼容路径由教材任务独占 SDK 客户端。每个工作槽只在一章内保留会话与工具修复上下文。换章时先确认旧会话释放，再轮换 MCP 服务、传输和随机地址，只有当前轮获准的工具可以执行。旧地址在任务运行中也会失效。取消等待原请求最多五秒，迟到成功、静默或中断失败均不能当作取消确认。Gateway 调度章节重试和恢复，默认桌面档案的章节写入与断点核对由 Rust 处理。供应商设置读写与本地历史目录仍使用 SDK 的 internal 入口，升级时单独复查。

### 自由导师单轮原音

[选项探测](../apps/gateway/src/runtime/router/runtime-options.ts)由各网关独立持有，同一运行时和模型只发起一次在途探测。正常结果缓存 10 分钟，错误保留 5 秒。保存或移除自定义供应商会同时作废该供应商的在途结果和缓存。网关关闭等待探针断开。切换后从 setConfigOption 回执读取新选项，handle.configOptions 可能仍是打开时的快照。以 handle.capabilities.audioPromptSupport 判定原音输入，只有 supported 显示录音入口。unknown、unsupported、transport-unavailable 分别提示未确认、模型不支持、运行时无法转发。[回合处理器](../apps/gateway/src/runtime/handlers/turn-handlers.ts)和 ACP 适配器在实际发送前再次检查会话。拒绝时不转写、不重发随附文字、不自动换模型。

[录音控制器](../apps/web/src/lib/coach-recorder.ts)使用所选麦克风，授权等待 20 秒。首帧后按样本数采集，29 秒自动结束。手动结束立即释放输入，1 秒内须收到采样结果。录音结束后离线重采样和编码限时 5 秒。Gateway 只接受 coach 通道 FREE_COACH 的[规范 WAV](../apps/gateway/src/runtime/handlers/coach-audio.ts)，限 30 秒、16 kHz、单声道 PCM16，不接受显式任务或工具。用户确认后随输入框文字发送。录音丢弃、隐藏、换设备、换模型、换会话或断连后不保留待发录音。LexDistill 对话台账仅保存原音标记、文本和回答。外部运行时、CLI 及服务商的留存范围另计。导师回答为文字，朗读由现有 TTS 播放。中断先停播，再等待模型停止确认。

2026-12-16 用已登录的 ChatGPT 原生会话测得 gpt-6-luna 不支持原音，切到 gpt-6.3-astra 后支持，切回又不支持。Astra 单轮正确返回合成数字，首段 9845 ms，完成 9950 ms。另一次首段 9775 ms 发中断，11819 ms 收到 INTERRUPTED，只有一个文本增量。计时从 Gateway 收到请求开始，无单轮费用回执。以上样本不用于判定发音质量或承诺延迟。

本地运行 `bun scripts/ops/verify-coach-recorder.ts` 需要 google-chrome，使用临时配置、虚拟麦克风和回环地址，校验手动结束、取消、自动截止、实际 WAV 长度及三次音轨释放，不请求模型。该测试不覆盖 Tauri WebView 和实体音频设备。

### 连续追问与录音隐私

导师按次确认发送录音。第二次发送沿用相同的用户、通道、模型、线程与工具集，仍需确认本轮音频能力。普通否定句不会因单个“不要”打开闪卡草稿丢弃工具。工具集或运行时改变时仍走会话隔离逻辑。2026-12-16 原生 Astra 两轮分别耗时 8545 ms 和 2547 ms，第二轮能按序回答前后两段合成数字。此项仅验证两次独立提交。

- 导师录音发送前可用“丢弃录音”清除。确认后原音交给所示运行时，文字输入、回答及其中可能包含的转述可进入对话历史。停止回合或清屏不撤回已发内容，也不删除服务商、CLI 或已有文字记录。
- [日语声调练习](../apps/web/src/components/pitch-coach/usePitchRecorder.ts)的录音仅用于本地分析，分析后释放。对照只在页面内存保留最近两次有效测量，点击“清除音高对照”、换词、换设备或卸载即清除。整词 TTS 仅提供读音参考，未验证最小对立词声调。
- [信号分析](../apps/web/src/lib/pitch-analyze.ts)采用固定版本 [Pitchy 4.1.0](https://github.com/ianprime0509/pitchy) 的 McLeod 方法。对去直流的 40 ms 窗以 20 ms 步进，先估周期，再过滤低清晰度、不足两周期和约 60–400 Hz 之外的信号。边界保留 0.1 Hz 插值余量。避免只在频带内找峰导致 440 Hz 被读成约 220 Hz。从第一至最后一个有效窗等分采样时段，列出基频中位数。整体及分段有效窗占比不足 30%，或任一段少于两个有效窗时不显示对照。该阈值用于过滤稀疏信号，未校准为发音评分。没有音节边界、噪声分类或教师评测依据，不能推断流畅度、英语音素和重音、日语长短音、促音或声调是否正确。
- 后续对照需要经授权且带教师标注的同一批录音，逐条关联目标读音、起止时间、错误类型及教师判定。按语种和现象分开记录一致数、误报、漏报与无法判定数。合成信号仅验证采样和计算，不计入教师对照。

### Linux 桌面录音

[WebKitGTK 授权处理](../apps/desktop/src-tauri/src/microphone_linux.rs)只处理本应用主窗口的纯音频请求。摄像、屏幕、非本地文档、页面加载中和重复请求直接拒绝。对话框默认拒绝，15 秒内须主动允许，返回后重新核对文档和可见性。WebKit 可能在同一窗口复用许可。每次采集仍由用户主动发起。设备测试等待上限 20 秒，采集最长 30 秒，切设备、离页、隐藏或设备断开时释放。

[录音入口](../apps/web/src/lib/mic-recorder.ts)为每次请求创建原生采样率的上下文和同源 [AudioWorklet](../apps/web/public/mic-pcm.worklet.js)。加载需要[安全上下文](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletNode)。处理器按[实际输入帧数](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process)写入限长的单声道缓冲，输出静音。5 秒内须有首包，超时、音频节点失败、设备断开和损坏数据不出结果。跟读直接分析原始样本，助教离线转换为 16 kHz 再封装 WAV。设备测试按[时域波形](https://developer.mozilla.org/en-US/docs/Web/API/AnalyserNode/getFloatTimeDomainData)的绝对峰值占满幅百分比显示。不能访问采样模块时返回错误，不改变用户选项或重试采集。

早期安装实验中，WebKitGTK 2.50.4 的 MP4 管线产生 0 字节，即使增装 libav 仍然失败。WebKitGTK 2.52.6 的 WebM 路径需要额外转码插件。上述录音路径均已移除。安装包声明 GStreamer 运行依赖，参见[工程手册](engineering-runbook.md#linux-录音复核)。安装态合成输入与模型原音验证是两个独立步骤。2026-12-17 的 ChatGPT Native 探测中 Luna 不支持原音，Astra 支持。运行时以本次实际探测为准。

## 一、统一领域接口

以 [AgentAdapter](../packages/agent-runtime/src/contracts/adapter.ts) 和 [AgentSession](../packages/agent-runtime/src/contracts/session.ts) 为准。interrupt() 返回带成功或业务错误的 Result，网关需要检查引擎返回值。用户请求取消、停止界面输出、引擎完成和工具清理分别验证。

## 二、事件流

### 桌面带练队列（旧版 Gateway）

桌面 Agent 通过私有管道把新消息及现有编号交给 [Rust 队列决策](../crates/lexdistill-storage/src/desktop/agent/sessions.rs)。Rust 按会话归属、归档状态和容量校验，处理文本边界，生成消息编号和时间。列出、选中及移除时仅传有序编号和必要的筛选参数，不重传队列正文。指定的编号失效时不得消费下一条。

旧版 Gateway 持有会话和内存队列，核对回执再同步提交。并发入队在提交时复查最后一个空位。排队启动先核对活跃语种、会话和选中对象，等待审批配置完成后再检查取消状态和对象身份。归档清空内存队列，重启不恢复未发消息。独立启动且没有桌面管道的 Gateway 沿用原有内存操作。

[AgentEvent](../packages/agent-runtime/src/contracts/event.ts) 定义适配器事件。普通回合与队列向桌面端发送统一的 [TurnExecutionSummary](../packages/protocol/src/schemas/turn-summary.ts)。结果取 outcome，失败信息取 failure.userMessage。旧别名不再双发。

## 三、ACP 多运行时原生对接机制 (`packages/agent-runtime/src/adapters/acp`)

`AcpAdapterPool` 根据宿主、运行时和输入大小选择执行路径。`AcpAdapter` 将运行时能力、审批和事件映射到 Agent 契约，Gateway 负责会话 MCP 端点及业务工具。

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
   - 学习会话创建时，`AcpAdapterPool` 选择执行路径，`AcpAdapter` 负责新建或恢复。仅在绑定、工具集和运行配置匹配时复用。
   - 用户做题过程的多轮答疑挂载在同一会话或网关台账记录下，保持上下文记忆连贯。
2. **Session MCP Tool Bridge**：
   - `AcpAdapter` 在创建会话时通过 `SessionToolBridge` 动态挂载按轮/按会话隔离的 MCP 工具，使 Agent 按需调用 `learning.content`、`learning.progress` 等工具。批改只接受本轮注册的 `learning.submit_grade.<会话 ID>`。
3. **安全沙箱与审批拦截 (Approvals)**：
   - 交互会话按策略生成 `APPROVAL_REQUESTED`。后台任务直接拒绝超出授权范围的请求。

---

## 四、Adapter 扩展约束

本架构通过统一的 `AgentAdapter` 契约保持领域业务代码与模型运行时解耦：

1. **`AcpClient` 统一接入**：
   - 由 `runtime-catalog.ts` 管理可用运行时。交互和普通批任务使用 `AcpAdapterPool`，教材章节使用 `AcpChapterDriver`。
   - 工具调用经 Session MCP Bridge 回落到本域注册的 `ToolRegistry` 执行与校验。
2. **`MockAdapter` / 测试桩**：
   - 仅用于集成测试中的受控回归验证，禁止用于生产旁路或伪造 AI 响应。

### 工具通道

会话 MCP 桥只提供本轮获准使用的工具，业务写入仍由网关领域模块校验。教材 MCP 的六个写工具按章节授权，结束后撤销作用域。

## 工具注册与验证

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

普通聊天和教材批改保持 `learnerLevel: 'UNKNOWN'`，不自动填入 `learnerDigest` 或 `topWeaknesses`。见[学习者模型](learner-model.md)。以下入口各自决定数据范围。

- 普通学情分析的被动读取只走本地规则。旧分析 API 指定 `refresh=1` 才使用学习摘要请求模型。缓存按仓库、学员、语种、日期、目标与统计内容、运行时和模型核对。返回旧报告和本地建议时标明来源，读取失败不能填成零。显式刷新与题库回合一起在网关退出时停止并等待释放。取消、超时、停止或释放未确认时直接报告错误。
- [大纲补题](../apps/gateway/src/modules/learning-progress/assessment/generation.ts) 只传目标语种和本批位置的考点、题型、级别。题库内容、来源、大纲标题和作答留在本机。模型须遵守 JSON 结构、题量、原文引用及题型限制。程序不能保证语义正确，使用者逐题审核后才能入卷。
- [单选题盲答](../apps/gateway/src/modules/learning-progress/assessment/blind-check.ts)按当前学员和语种从待审版本重建输入。确认后新建无工具回合，仅传语种、原文、题干和选项。参考答案、解析、标注、个人档案和题目来源留在本机。模型只返回选项字母或问题类别，本机比较参考答案。分歧禁止批准，结论一致仍需人工确认。运行中的任务可显式取消。
- [自选原文](../apps/gateway/src/modules/learning-progress/assessment/material.ts)在本次确认后额外传递选段。来源名称、网址和权限字段留在本机。原文按不可信数据处理，引用必须逐字存在，模型不得替换原文。一次确认 1 至 5 段，总计最多 8000 字符。按顺序每段一道阅读细节题，答案语义由使用者审核。读取网址或本机预览都不派发模型。
- [分项定向练习](../apps/gateway/src/modules/learning-progress/assessment/focus.ts)按当前语种核对分项代表题，重建[分项汇总](learner-model.md#给助教的内容)。本机预览包含传给模型的全部学习字段。按学员与语种签发独立的五分钟单次授权，可撤销。发送前与落库前复核轨道、分项证据及待审冲突。教学重点由本机按样本数和答对比例确定，回复须引用该字段。题干和选项使用目标语，方法、下一步和解析使用中文。对未用引号隔开的日文假名、韩文或完全缺少汉字的讲解报错，整批不入库。字符检查不能判定内容是否通顺或含义是否正确。按补题任务处理取消和状态查询，建议不存正文、不重放。只保存通过校验的一道待审题及任务元数据。该操作不会重置英语小测复盘时间。
- [英语阅读复盘](../apps/gateway/src/modules/learning-progress/assessment/coach.ts) 先查当前轨道和已交卷题目，预览意图、语种、目标类别、技能、作答条件及有记录的汇总数据。按本次请求核对[一次性授权](../apps/gateway/src/modules/learning-progress/application/coach-previews.ts)，五分钟有效，可撤回。发送前及接收时重查目标和作答版本。原文、原答、笔记、账号、卷号与授权令牌都不进入模型提示。回复仅可引用已提供的证据分组。回执保留生成时间等元数据，建议正文不写入学习库，撤回不能收回已发送的数据。

补题和复盘共用[独立文本回合](../apps/gateway/src/modules/learning-progress/application/isolated-text.ts)，选择用户指定的运行时、模型和思考深度，每次创建临时会话，不挂应用工具，不复用聊天记录。回合上限 120 秒，停止与关闭各等待最多 10 秒，迟到的创建结果仍须关闭。流结束而未确认完成、取消或关闭未确认均不接收内容。[请求登记](../apps/gateway/src/modules/learning-progress/assessment/model-requests.ts) 允许按原身份核对状态，进程退出后遗留的运行记录到 150 秒视为未确认，不自动重发。补题可重放已完成的版本号回执，复盘不可重放正文。

## Pi 组件评估

**2026-12-16 验证结论**（[交接台账](desktop-learning-plan.md#交接台账)）

- O1 复用 OpenTelemetry。Agent 追踪使用独立的本地 SQLite 导出器，不进入 OTLP 队列。设置 `LEXDISTILL_AGENT_TRACING=0` 可关闭。受控试验中的 Pi Telemetry 1.10.0 内存记录保留了异常原文，需要额外脱敏与容量控制，未引入。
- D1 暂不采用 Pi Durable 1.10.0。官方静态入口编译后可在无全局 Node 环境运行，但外部调用发出后强退，允许一次重试会产生第二次请求。禁用重试只能保留中断状态。SQLite v002 将章节回执与学习内容一起提交，重启后保留未决请求。
- H1 未触发。Chord 只作为 Pi Durable 的隔离试验依赖。产品仍由 Gateway 管理任务，单章提炼超时立即撤销章节权限，最多等 5 秒确认同一请求已取消，未确认则停止复用该 Worker。

**以下是 2026-12-15 的选型记录。** 本机 Pi 源码快照为 [356d346e4](https://github.com/earendil-works/pi/tree/356d346e48a8c88f59e92981b20ffe30245cc39f/packages)，三个官方包的本机清单均为 1.7.0。下表的 npm 版本来自本次独立查询，供复核。正式采用时仍需按通过验证的版本固定依赖。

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

### O2 · AI 运维观测（旧版 Gateway）

Gateway 使用 OpenTelemetry 的独立 Agent 追踪上下文。每次打开、请求和关闭在私有管道传递 W3C `traceparent`，Rust TurnForge 宿主为本次命令创建子 Span。回执需通过名称、父子 ID、耗时和状态校验。审批等待关联当次请求，复用会话时不沿用首轮上下文。原生进程不持有导出器凭据，不写遥测库。

追踪明细只用于本机排障。运维指标需显式开启，通过独立的 MeterProvider 汇总上报。查询、指标口径、告警和清理步骤见[本机观测手册](../ops/ai-observability/README.md)。

### D1 · 一章教材的恢复对照

2026-12-16 结论为继续使用 Gateway 和 SQLite，不引入第二个执行器。Pi Durable 1.10.0 的独立编译试验中，发出请求后进程退出，允许一次重试时共发送两次，关闭重试时保留 interrupted。两种产品路径都需要自己的计费确认逻辑。现有 Gateway 仍是唯一状态所有者，未出现 H1 要求的共享写入场景。

#### 智能导入的自动启动条件

新本地 PDF 的「智能导入」会发起一次目录识别。目录和正文分别使用当前偏好。手动模式仍可选择目录页范围。网关在识别前和后台启动前分别按当前用户和文件指纹检查已导入教材。

- 仅支持可从 PDF 文字层独立比对的目录。目录标记之后的标题与印刷页号需要依次匹配。标题重复、特殊章节、无效层级或漏项都需要人工核对。
- 偏移来自模型的页码对应值，缺失时以目录末页作候选。至少要有两个任务切分面，第一章紧接目录。各章起点须严格递增，明确标注的结束页须与下一章边界或文件末页匹配。逐一核对物理首页的首行文字。此检查不证明原书目录已列出所有正文或附录。
- 识别和检查本身不保存教材。自动启动携带网关签发的目录凭据，禁止指定旧文档或强制覆盖。网关重启后凭据失效。停止识别会中止请求并丢弃晚到结果，已发生的模型用量仍可能计费。进入正文阶段后沿用后台任务的取消与回执机制。

#### 连续导入的资源与限流边界

- [章节驱动](../apps/gateway/src/infrastructure/acp/chapter-driver.ts) 按当前执行路径管理原生进程或 SDK 连接。一个工作槽同一时刻只处理一章，章内修正沿用会话。换章先释放旧会话，再换 MCP 地址及会话。关闭结果不明的槽停止接单。
- [PDF 队列](../apps/gateway/src/modules/library/application/pdf-import/pdf-chapter-queue.ts) 只预取 queueCapacity 份切片，正在处理的章节另计。共用源 PDF 的复制操作串行。轮到本章才逐页检查及备图，备图失败清理未派发文件。换章确认释放后删除上一章文件，最后一章和未领取的切片随任务回收。该上限按章计，单章页数、源文档与渲染仍会影响内存。
- [调度器](../apps/gateway/src/modules/library/application/agentpool-textbook-runner.ts) 只在当前导入任务内停止派发。明确的 RPC 429、原生失败回合的额度错误或同会话同回合的终止限流通知与失败请求匹配时生效。忽略其他回合、SDK 正在重试的通知和错误正文中的数字。尚未发送的章节不再发起新请求，已经发出的其他章节可正常收尾。不能确认的请求保留待确认。

#### 章节请求与回执

- [导入入口](../apps/gateway/src/modules/library/application/textbook-pipeline.ts) 对目录、来源、语言、模型、思考档位、运行时、覆盖选项及提取设置计算 SHA-256。未传教材 ID 时按用户、语言和来源生成稳定 ID。桌面端优先使用已保存的教材 ID。没有自动复活的后台任务，恢复须重新启动同一教材的提取。
- [请求表](../packages/storage-sqlite/src/adapters/library/chapter-requests.ts) 只保留当前任务各章的检查点。目录、任务和 prepared 同事务建立。重新打开相同输入的 processing 任务复用原任务和次数。输入发生变化视为新任务，任何 pending 都会阻止改目录和再次提取，包括强制覆盖。
- 每次 ask 前原子核对任务、所属教材、章节和剩余次数，写入 pending。登记成功至实际派发间的短窗口也按未决处理。请求抛错、未知终态和停止未确认均不自动重发。确认结束但没有提交时记录 settled，只有可修正的内容校验或缺少提交才可按预算再请求。
- [整章事务](../packages/storage-sqlite/src/adapters/library/lesson-content-transaction.ts) 同时写入学习内容、索引、ready 和 committed。尝试标识不匹配时整笔拒绝。任务检查点失败后再次进入，核对原任务、输入、章节及已提交尝试，按已保存章数重算完成数。
- 待确认入口在教材导入页。核对服务商记录后可以保留待确认或明确放弃该次结果。放弃时再次核实归属、运行状态与尝试标识，记为 abandoned 并结束原任务。放弃不会取消外部请求、退费或发起新请求。重新提取可能重复计费。旧版能读升级后的章节，但没有这套发送保护。

#### 验证范围

[独立进程测试](../apps/gateway/src/modules/library/__tests__/chapter-recovery.integration.test.ts) 在临时库中覆盖下表。空 PATH 的 Linux 合成驱动复用 sidecar 打包插件，三种退出各观察到一次派发，重启后提交章数分别为 1、0、1。真实 gpt-6-luna low 在正常完成后重开 SQLite，确认只派发一次。进程强退只使用受控驱动。用时、首测失败及门禁见[交接台账](desktop-learning-plan.md#交接台账)。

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

### AgentPools 0.1.11 评估（2026-12-17）

核对 [Rust 主库](https://github.com/yitom486/agentpools/tree/v0.1.11)、[acp-engine 适配器](https://docs.rs/agentpools-acp-engine/0.1.11/agentpools_acp_engine/) 和 [Node 类型](https://github.com/yitom486/agentpools/blob/v0.1.11/bindings/node/api.d.ts)。本机 9e434a9 与上游 Cargo.toml 一致，npm 最新版本同为 0.1.11。Rust 核心与适配器 28 项离线测试通过，含受控 sidecar。这次 0.1.11 基线评估只覆盖离线测试。后续候选实测见下文。

- 当前网关已有 ACP 适配器池。题目生成、独立解题和跨学习者的请求须使用各自的会话。AgentPools 默认释放租约会保留工作会话，复用盲答工作线程时可能看到原键。禁止将出题会话直接交给解题任务。仅共享进程时仍需明确重置会话，核对取消确认、失败清理与请求回执。
- [共享进程的取消路径](https://github.com/yitom486/agentpools/blob/v0.1.11/crates/agentpools-acp-engine/src/shared_process.rs#L585-L634)在发出取消后，原请求返回与取消等待到期均可能返回 `Cancelled`。后者不能证明执行已经停止。应先在上游区分停止已确认与未确认，隔离未确认的租约，并测试同进程其他任务不受连带影响。不能把该状态直接映射为本项目的取消成功。
- Dawnsight 的 `apps/desktop/src-tauri/src/agent_pool.rs` 可参考其按任务创建池、固定模型与推理深度、限制队列的做法。未来优先在同一本教材的连续章节上试验。评测同一组材料的排队、耗时、峰值内存、取消释放、隔离和进程故障影响。确认收益和跨平台安装后再决定是否替换现有调度层。
- 以上为 AgentPools 评估时的结论。当前路径见[模型接入边界](#模型接入边界)。

### AgentPools 0.2.0 与原生试卷识别

[上游 v0.2.0](https://github.com/yitom486/agentpools/actions/runs/50017816577) 已发布。网关锁定 npm 主包与五个平台包。构建时由 [inline-import-pool](../apps/gateway/scripts/inline-import-pool.ts) 核对版本并静态嵌入当前平台扩展。超出原生输入预算或没有桌面宿主时，试卷与印刷答案通过 [pdfImportAdapter](../apps/gateway/src/infrastructure/acp/import-pool.ts)，以当前网关可执行文件的 `--acp-engine` 入口启动锁定的 `@yitom/acp-client` 0.4.11。引擎入口只处理标准输入输出协议，不启动 HTTP 和学习库。开发态由 Bun 直接启动同一 SDK 入口。

每次只给一个原生工作进程一组预览过的页图。开启临时会话、只读沙箱并禁用应用工具，按选择设置并核对模型和思考深度。仅完整结束且资源释放成功的结果进入后续验证。截止时间由 `runIsolatedText` 负责，中断需原请求返回取消事件。引擎崩溃、晚到成功与无回执均不自动重试。人工审核、页组恢复与幂等仍归题库服务。其他运行时、教材章节、聊天和出题保留各自路径。批量并发尚未启用。

#### 批量调度与独立引擎预检记录

教材切片、PDF 本机预览、结构化 CSV 和 JSON 校验不需要模型池。教材章节可各持一个新会话，在章内保留工具提交与修复上下文。独立试卷页组、出题和盲答各自使用新会话。应用拥有预览授权、任务归属、幂等、事务和人工审核。只对同权限同配置的独立单轮请求使用专用池的 `askFreshBatch`，多轮任务使用 `acquireFresh` 并等待 `finish()`。中断以原请求的停止原因为准，回执缺失、晚到成功和关闭错误均须保留，禁止自动重发。

网关目录执行 `bun run engine:build <新目录>`，从项目锁定的 `@yitom/acp-client/sidecar` 编译独立引擎并生成 `engine.json`。校验平台、版本、摘要后将可执行文件作为 acpEngine 的 program，显式指定 `engineRuntime=codex-native`。摘要用于检出构建不一致，发布还要验证签名。

Linux x64 上独立编译的 Bun 程序加载候选 Node 扩展，用 0.4.9 引擎、gpt-6-luna low 和临时只读会话，双路并行输入含不同随机码的合成短文和单选题。第三项询问之前的码，预期 NONE。三项顺序与内容相符，退出时排队、活动、关闭错误和异常工作线程均为零。受控验证中，主动取消一个批次不影响相邻批次。如果共享进程整体退出，两项在途请求都会报错，系统不会自动重发，下一项会新建会话。Linux x64 另测官方打包工具生成的本机目标依赖，离线安装两个 tgz 后由独立编译的 Bun 再次验证三条合成任务。这组数据来自正式发布前的独立引擎。各平台的桌面安装、内存和批量吞吐仍须分别验证。
