# LexDistill 桌面端系统架构

当前开发版由 [Tauri 桌面宿主](../apps/desktop/src-tauri/src/lib.rs)或 [GPUI 预览客户端](../apps/native/src/launch.rs)直接调用 Rust 服务。已移除 Bun Gateway。交付状态见[交接台账](desktop-learning-plan.md#交接台账)，试用时的档案隔离见[试用说明](../README.md#linux-原生客户端试用)。

### Rust 学习核心和存储

[学习核心](../crates/lexdistill-core)负责排程和技能计算。[存储库](../crates/lexdistill-storage/src)负责 SQLite 事务、在线快照和回放。[本地运行时](../crates/lexdistill-runtime/src)组合学习操作、导入处理、公开资源和私有管道分发。三个库都能脱离 Tauri 和 Bun 编译、测试。桌面宿主选择文件路径，处理授权、窗口、任务调度和命令传输。

- 桌面端通过 Rust 导出[单文件备份](db-backup-recovery.md)。只读回放按学习者检查每条事件的版本、输入和排程结果，供验收使用。[桌面复习命令](../crates/lexdistill-storage/src/desktop.rs)使用 SQLite 写事务核对用户、词汇归属、原到期时间及复习次数，计算 FSRS 并保存排程、事件、按 UTC 日期和卡片语种统计的活动与连续天数。仅当前语种更新主档案镜像。
- [桌面复习](../apps/desktop/src-tauri/src/local_review.rs)通过 Rust 读取[卡片列表](../crates/lexdistill-storage/src/desktop/cards.rs)和提交评分。[存储层](../crates/lexdistill-storage/src/desktop/catalog.rs)检查建库和迁移记录，学习与语音资源随[运行时](../crates/lexdistill-runtime/resources)交付。
- [AI 导师](../crates/lexdistill-runtime/src/tutor.rs)通过 [Rust Agent](../crates/lexdistill-agent/src)接入 TurnForge。界面收起时保留会话与当前回合。见 [Agent 运行时](agent-runtime.md)。
- [手机预览](../apps/mobile/README.md)独立使用本机 SQLite 和 Rust 排程。卡片与复习记录不与桌面同步。Bun 用于前端构建和跨语言测试，手机运行时无需网关。

## 迁移前的 Gateway 架构（历史记录）

下文保留当时的请求边界和选型依据。旧 Gateway、完整模式和 TS 后端的说明仅适用于迁移前版本，部分源码路径已移除。

学习库遵循主线的 SQLite 基线，遥测时间线使用独立存储。教材任务的同步和后台入口共用请求校验，由宿主注入遥测与 MCP 依赖。Gateway 独占教材提取调度，SQLite v002 在派发前登记请求，随后将提交回执与整章内容放进同一事务。重启后先核对[章节请求与回执](agent-runtime.md#章节请求与回执)。遥测记录不参与恢复。

旧版 Gateway 进程管理 负责端口选择、私有管道、启动和有时限的回收。桌面宿主提供数据库与组件路径，Windows 宿主同时绑定 Job Object。只有成功启动并且仍存活的子进程才能提供连接地址，服务就绪仍由连接结果确认。完整模式使用随包交付的 Bun Gateway。

- HTTP 与 MCP 通过同一评分入口提交 `rating` 和原始 `expectedDueAt`。桌面启动的 Gateway 通过[已有进程管道](../crates/lexdistill-runtime/src/pipe.rs)请求写入。每次启动有独立通道标识，宿主选择库路径，运行时使用本机时钟并在读取时限制每行最多 2 MiB。未收到回执时应刷新卡片核对结果，禁止切回 TS 重写。独立启动的 Gateway 仍使用 TS 事务，兼容仅带评分的旧请求。
- 默认桌面档案 `student_web_01` 的档案读写、今日进度、卡片列表和评分经[宿主命令](../apps/desktop/src-tauri/src/local_review.rs)直接访问 Rust。完整模式每次最多取 500 张。[本地复习](../apps/web/src/components/review/LocalReview.tsx)每次只取一张到期卡，评分后重读。[卡片查询](../crates/lexdistill-storage/src/desktop/cards.rs)在同一 SQLite 快照中按用户和语种读取总数、到期数、下次到期时间与分页结果，到期卡优先，同组按 ID 排序。
- `--review-only` 跳过 Gateway 端口选择和进程启动。正常启动连接失败时可手动进入本地复习。学习和语音资源随 Rust 库交付，更新源数据时用旧同步脚本重新导出，CI 比对公开内容。运行时由 Rust [创建新库并检查迁移记录](../crates/lexdistill-storage/src/desktop/catalog.rs)。已有库升级由完整模式处理。其他档案、浏览器、HTTP 和 MCP 的读卡仍走 Gateway。Rust 库本身不启动服务。

### 学习目标和今日活动

桌面端通过 [Rust 学习进度查询](../crates/lexdistill-storage/src/desktop/progress.rs)在同一个 SQLite 事务中读取档案及 UTC 当日活动。省略语种时使用主档案的当前语种。已有档案只读，缺失时按评分事务的默认值初始化，重复活动行会使请求失败并回滚。宿主确定账户、文件和时钟，查询时 WebView 只可指定查看的语种。

[完整模式和本地复习](../apps/web/src/queries/language-profile.ts)按作用域分别缓存。完整模式同步到原有档案状态。本地复习临时切换语种，不修改主档案。两种入口都在 UTC 跨日及窗口恢复时刷新。技能雷达和今日学习计划仍走 Gateway。

默认桌面档案在学情页和本地复习中共用[学习历史查询](../apps/web/src/queries/activity-history.ts)。Rust 在同一个事务内读取所选语种的目标、连续天数和日期范围内的活动，使用宿主时钟，按 UTC 日期升序返回截至当日的记录。查询范围为 1 至 366 天，日历显示最近 28 天。缺少记录的日期按零活动显示，不写入活动表。重复或无效日期会使查询失败。目标和连续天数取该语种当前值，历史达标状态沿用当日记录。浏览器和其他档案继续用 [Gateway 接口](../apps/gateway/src/modules/learning-progress/persistence/activity-plan.ts)。

默认桌面档案的[当日补记](../crates/lexdistill-storage/src/desktop/progress/manual.rs)由宿主指定账户、库和时间。页面只提交语种、日历日期、项目和该项原计数。Rust 拒绝非当日请求，在 SQLite 写事务内核对计数，将答题或闪卡增加 1，回读校验后提交。旧请求重放时返回冲突，页面重新读取日历和进度。不同项目可以分别累加。与真实评分共用[活动统计](../crates/lexdistill-storage/src/desktop/activity.rs)，只有当前主语种会更新主档案镜像。补记不生成评分事件，不更新 FSRS 排程。浏览器和其他档案沿用 Gateway 补记接口。

当前语种由主档案指示，语种行保留自己的历史水平、考试目标、日常交流设置、可选目标分与考试日期。默认桌面档案在完整模式和本地复习中都由 [Rust 保存设置](../crates/lexdistill-storage/src/desktop/progress/settings.rs)。宿主传入账户、路径和时间。表单提交打开时的主语种、昵称、所选语种原有设置和修改内容。Rust 在 SQLite 写事务内核对原值，拒绝冲突，保留并发复习产生的最新计数。语种行、主档案镜像和当日进度回读在同一个事务中完成。重复提交相同目标时直接返回当前快照。浏览器、其他档案及网关接口仍使用 [Gateway 档案更新](../apps/gateway/src/modules/learning-progress/persistence/profile.ts)。

v003 保留原 studyGoal，仅将原来选择日常会话的档案开启交流目标。未设置的分数和日期保持空值，换考试时清除上一考试的分数和日期。旧版备份首次打开按版本前向升级。

[首次引导](../apps/web/src/components/user-profile/useStartingPoint.ts) 按语种保留未提交的草稿，确认时只提交当前选择。核对保存回执后，取消旧计划查询并刷新学习数据。对于已预加载的今日计划，[网关](../apps/gateway/src/modules/learning-progress/persistence/activity-plan.ts) 调用[学习核心](../packages/learner-core/src/daily-plan.ts) 调整与入门水平和字母条件有关的步骤，沿用计划 ID、已完成记录、课程单元和独立练习计划。返回的 focus 仅表示首页优先展示的活动。自评不会写入单元掌握度。

[离线短练习](../apps/gateway/src/modules/learning-progress/domain/daily-warmup.ts) 作为当日计划的一部分，按用户、语种、日期及计划 ID 保存到 v004 的 warmup_json。每题约 2 分钟，默认两题。学习者可选择 2、4、6 分钟。已答题目保留，不允许将总时长缩短至已完成题数以下。换题只替换当前未答题，暂停期间只能继续。快照可选字段 resumed 标识曾经继续过的练习，防止首答前换目标并继续后刷新导致原题被替换。网关核对版本、题目和选项后判定答案并保存反馈。重复提交或过期界面不会增加进度。

题目来自本地原创材料。交流与备考同时启用时交替安排情境回应和阅读理解。交流题考察情境选择，不能据此判定口语能力。阅读题不提供考试估分。短练习结果独立保存，不修改课程掌握度、教材位置和正式考试记录。

### 考试专项与复盘

今日页按当前语种档案提供 IELTS 或 JLPT N2 [专项入口](../apps/web/src/components/exam/ExamPracticeCard.tsx)。专项与每日短练习各自计数。目标分来自档案，未设时保持为空。首版每类一道本地原创微任务，同题重练沿用相同题面。练习不改变目标分、掌握度、正式考试记录或当日打卡。

- IELTS 听力练习识别更正信息，阅读区分原文矛盾和信息缺失。写作用 Task 2 论证段练习，口语用 Part 1 问答。两者按 [IELTS 评估维度](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail)设计自查问题，由本人确认一个改进点。只保存自评，不推算 Band 分数。
- JLPT N2 提供近义替换、句子填空、通知信息检索与听力课题理解。题型参考 [JLPT N2 题目目的](https://www.jlpt.jp/e/guideline/pdf/n2_e.pdf)。[官方计分说明](https://ns.jlpt.jp/e/guideline/results.html)区分语言知识、阅读、听力，单题正误不能推算考试得分或合格结论。
- 听力材料通过当前 TTS 设置朗读，播放结束后开放选项。网关只判定选项，不认证实际听音过程。口语使用本机麦克风，回听后填写笔记，换题、隐藏页面或离开时清除原音。专项不上传录音，不调用模型打分。换题或关闭前需保存文字，未提交的草稿不会跨页面或重启保留。

[原创题库](../apps/gateway/src/modules/learning-progress/domain/exam-practice.ts)维护版本化题号、目标技能、题干、标准答案与判定依据。题面、量表或答案变更时使用新题号。网关按语种档案复核目标，严格校验提交。客观题的答案和解析只随交卷回执返回。SQLite v006 的 exam_attempts 以用户、考试、题号、轮次为联合主键，立即事务中原样重放返回已有回执，异答或跳轮拒绝。[历史读取](../apps/gateway/src/modules/learning-progress/persistence/exam-practice.ts)按原快照展示各轮题面、作答、依据和时间，不用新题重判旧练习。重选原目标后仍能复盘。

### 题库、测验和学情

[题库接口](../apps/gateway/src/modules/learning-progress/http/assessment-routes.ts)在 `/api/assessment/:userId/:lang` 下按学员与语种确定仓库。所有开卷、存草稿、交卷、审核、争议和模型任务由 Gateway 核验。学习库是单机本地存储，分学员查询不能充当网络身份认证。不要把本机网关开放给其他设备。

- [v008](../packages/storage-sqlite/src/migrations/v008-assessment.ts) 的 `assessment_versions` 存题目内容，`assessment_origins` 追加来源与修订。开卷时 `assessment_papers` 冻结请求、大纲和判分版本，`assessment_paper_items` 按顺序引用来源。每次读取先[核对冻结快照](../apps/gateway/src/modules/learning-progress/assessment/paper-snapshot.ts)，未交卷接口不返回答案和解析。原答、逐题得分依据和学习活动在同一事务提交。
- [导入](../apps/gateway/src/modules/learning-progress/assessment/import.ts) 预览和提交使用相同解析和冲突检查。有修改时需匹配本次预览，整批写入或全部拒绝。外部题目用所属文件、题号与内容追溯，原有出题任务继续保留自己的提交语义。来源字段不会触发请求。用户点「读取网址」时，[独立读取入口](../apps/gateway/src/modules/learning-progress/assessment/source.ts)校验公开 HTTPS 域名、每跳解析的 IPv4 地址、证书主机名和媒体类型，返回可编辑的 UTF-8 文本和最终网址。连接使用检查过的地址，最多三次重定向，网络限时 15 秒，响应上限 1 MiB。
- [原文库](../apps/gateway/src/modules/learning-progress/assessment/archive.ts)使用 [v011](../packages/storage-sqlite/src/migrations/v011-reading-materials.ts) 的 `reading_materials`。显式保存完整正文，按学员、语种、名称和网址归档，在立即事务内追加版本。列表仅读元数据，读取正文时重算内容和材料指纹。备份随学习库恢复。保存与生成两步独立，不回填旧题的来源全文。
- [原文出题](../apps/gateway/src/modules/learning-progress/assessment/material.ts)将学员、语种、原文、来源与题型绑定到预览。沿用独立模型回合和原有题目版本表。原文来自已确认输入，模型只提供题目、答案、解析和原文引文。预览绑定选段顺序，一次派发，按位置匹配引用，整批事务保存。material-v1 每题记录对应选段的来源摘要。题目逐条审核，再按普通 AI 题规则入卷。
- [AI 草稿校验](../apps/gateway/src/modules/learning-progress/assessment/draft-quality.ts)用于生成、待审展示、盲答前置条件与批准。仅对比题面可见内容，保留原文大小写，不改写已有题目或评分。明确答案标记、空占位答案、只有标点的引文会阻止生成。引文仍须按对应选段逐字核对。错误不触发第二次模型请求。
- [本地错配检查](../apps/gateway/src/modules/learning-progress/assessment/choice-quality.ts)复用在 AI 出题写入与待审批准前，限定英语、日语和韩语阅读单选中可明确识别的时间或地点直接问句。历史题不回写。独立盲答复用 v009 的 questions 互斥和请求回执，token 取含学员、语种和内容的题目版本摘要。生成使用独立的预览摘要。盲答结论随待审题返回，批准在写事务内重新检查，不产生作答证据。
- [今日加练](../apps/gateway/src/modules/learning-progress/assessment/today-practice.ts)单独读取当前档案的推荐与已开卷状态，复用分项选题、原卷快照和判分。首页独立查询，不向助教计划工具附带题源，不改冻结模板。开卷复核当前语种、UTC 日、推荐令牌和顺序，重复请求取原卷。
- [分项推荐](../apps/gateway/src/modules/learning-progress/assessment/next-practice.ts)在只读快照内挑选同组未开卷材料，预览不返回题干或答案。确认时在开卷写事务内重算推荐并核对令牌与题目顺序。
- [智能教材导入](../apps/gateway/src/modules/library/application/smart-outline.ts) 复用目录识别及后台提取。网关用原 PDF 的文字核对完整目录和任务首页，限定新教材，发回绑定用户、文件指纹和物理页目录的校验凭据。后台启动时重新读取文件并校验，沿用原有事务建立目录及章节检查点。疑点进入人工核对，未确认草稿不写入学习库。
- [原生试卷识别](../apps/gateway/src/infrastructure/acp/import-pool.ts) 由网关组合层注入。每次授权的页组独占一个 AgentPools 工作进程和临时会话。网关以 `--acp-engine` 子命令运行随包 SDK，不在子进程中建库或监听。启动、模型、取消或释放无法确认时不采用结果，不切换模型或自动补发。教材继续经 [SDK 章节驱动](../apps/gateway/src/infrastructure/acp/chapter-driver.ts) 使用 MCP 工具。同章纠错保留会话，跨章仅复用连接和工作槽。会话释放失败时停止该工作槽。教材任务独立控制限流与派发，已派发的回执仍归各自章节。按用户设置预取切片，文件归任务工作目录所有，换章确认释放后回收。
- [PDF 试卷](../apps/gateway/src/modules/learning-progress/assessment/pdf-exam.ts) 先在本机渲染所选页。一次性预览授权绑定学习者、语种、整份原件摘要、来源、权限和选定页图。模型只接收选定页图及识别所需指令。模型声称识别完整仍需人工核对。页码、格式、重复题或答案出处校验失败时整批回滚。数据库保存题目、出处、答案证据和请求回执，不保存试卷原件或预览图。
- [v012](../packages/storage-sqlite/src/migrations/v012-assessment-pdf-ranges.ts) 为新试卷识别请求记录原件 SHA-256 和页码范围，外键关联同学员、同语种的请求。旧记录保留且不推断页组。[页组恢复](../apps/gateway/src/modules/learning-progress/assessment/pdf-progress.ts) 按原请求状态计算可续页，登记时在同一事务复核重叠。仅未确认的中断允许显式核对后再发起，核对版本须匹配所选页和全部冲突请求。失败和已确认取消的请求可重新预览。
- [大纲匹配](../apps/gateway/src/modules/learning-progress/assessment/coverage.ts) 对不同材料做最大匹配。已审核版本才可入卷，具体要求和不限级别的要求共享题池。预览、补题和组卷共用[位置匹配规则](../packages/learning/src/practice/syllabus-slots.ts)。匹配结果变动后需重新检查。AI 一次最多补五个缺口，结果进入待审区。
- [v009](../packages/storage-sqlite/src/migrations/v009-assessment-review.ts) 的 `assessment_model_requests` 在模型调用前登记请求，成功时与新题一起写入回执。`assessment_reviews` 记录批准、弃用、暂停统计与恢复决定。暂停按版本生效，不改原答和卷面分。原卷可核对历史，审核时须重新校验冲突。
- [作答依据](../apps/gateway/src/modules/learning-progress/persistence/practice-history.ts) 和[英语阅读小测](../apps/gateway/src/modules/learning-progress/assessment/reading-profile.ts) 按需从权威记录重算。前者跨来源汇总，后者只采用内置小测的已确认版本。算法和可解释范围见[学习者模型](learner-model.md)，模型可见的字段与授权见[运行时边界](agent-runtime.md#五上游学习者画像注入状态与多视角路线图)。

- [分项定向练习](../apps/gateway/src/modules/learning-progress/assessment/focus.ts)按本机作答证据实时重建最小摘要，网关限定学习轨道和授权范围，桌面只传定位与一次性确认。生成沿用隔离的题库任务与待审题事务，不另建画像副本，不迁移旧记录。
- [错题跟踪](../packages/learning-algorithms/src/mistake-follow-up.ts)按已交卷的有效题目版本计算，使用完整历史，分页只裁剪明细。分项页沿用既有开卷命令，题库重练仍要通过版本、状态和归属校验。下一组推荐在开卷事务内同时核对新材料与错题记录。题源定位字段不进入阅读复盘指纹或模型提示。

- [换材料验证](../packages/learning-algorithms/src/practice-stage.ts)复用跨日重做记录、独立首答分组和整卷取样规则。网关按当前学员和语种读取原文库指纹及最早保存时间，交卷时已有同文的记录不计入换材料成绩。推荐令牌纳入重做依据和新材料结果。按本机记录重算，不改原有试卷、学习档位或模型权限。

### 阅读与教材复测

[阅读来源](../apps/gateway/src/modules/curriculum/persistence/curriculum-content.ts)按用户隔离。默认账号只共享内置示例。历史分类键 ai 仍供路由使用，本地练习标为 local_template。抓取新闻后仅保存公开摘要、日期、出处和配题。只有本次抓取确实显示更长正文时才标记原文摘录。外部新闻源全部失败时不生成篇目。

[阅读交卷](../apps/gateway/src/modules/learning-progress/persistence/reading-practice.ts)只接受篇目 ID、从 1 起连续递增的轮次与按题序排列的选项键。网关核对篇目权限、原题和选项。SQLite v005 的 reading_attempts 与学情、打卡在同一个立即事务中提交。同一轮原样重试返回已有回执，异答或跳轮拒绝。单题即时反馈未交卷时不计入学习记录。

[隔日复测](../apps/gateway/src/modules/learning-progress/domain/reading-review.ts)针对日语新闻的证据推断题。最近一次答错的选择与复测题独立保存，原题订正不抹去它。沿用 UTC 学习日，次日用本地新情境复测。答题记录与整篇练习分开，复测不重复增加篇数。教材保留章节题目快照，修改通过 previousAttemptId 关联原记录，新题独立作答。题内随问复用导师面板，用户可返回正在练习的题目。

### 写作练习回执

[写作接口](../apps/gateway/src/modules/practice/http/textbook-practice-routes.ts)沿用教材预览批改。桌面端为每份提交生成 UUID，核对返回的请求号、题号与答案。相同请求的[本地回执](../apps/gateway/src/modules/practice/persistence/writing-receipts.ts)由 SQLite v007 的 `writing_receipts` 保存。主键由学员和请求号组成，输入指纹约束题目、语种、答案和本次传入的模型设置。旧调用者省略请求号时由服务端生成，无法靠重复发送无编号请求去重。

[写作工作室](../apps/web/src/components/subjective/useSubjectiveGrading.ts)在派发前将请求号和所选运行时、模型、推理深度一起保存到本机草稿。无法保存请求号时不发起批改。单独的 `POST /api/practice/:userId/grade-subjective/receipt` 可核对本地结果并补齐错题，不能启动模型。旧草稿缺少模型设置时按旧格式尝试匹配指纹。匹配失败时不能当作未提交。

批改前先占用请求号。明确失败可释放占用，执行中断且结果未知时继续保留。模型返回后核对所选模型、量规与评分时间，在同一事务中保存评分和 [v010](../packages/storage-sqlite/src/migrations/v010-writing-grade-context.ts) 的 `writing_grade_context`，再用短事务写错题和完成标记，事务失败后可只补写本地事实。已完成的请求返回原结果，不重复调用模型或覆盖用户之后的错题复习进度。与正式教材作答、阅读交卷和考试专项各自独立。

学情只收录已经完成、具备语种、考点、评分时间、模型和量规的写作。读取时将上下文与原回执指纹、评分内容一并核验。校验值可发现本地数据不一致，不能证明评分准确或抵御有意伪造。旧回执缺少元数据，原样保留。学情返回模型分和来源，不返回答卷、评语、参考表达及请求号。

## 一、系统上下文架构 (C4 Context Diagram)

```mermaid
C4Context
    title LexDistill - 系统上下文图 (Level 1)

    Person(learner, "外语学习者", "使用 Web 浏览器或桌面客户端进行刷卡复习、练习做题、查看错题本及接受 AI 个性化批改与辅导")

    System(studyStudio, "LexDistill 系统", "提供自适应练习出题、FSRS 间隔复习调度、AI 智能批改诊断、能力画像与学习资产管理")

    System_Ext(acpRuntime, "ACP 运行时", "管理模型会话、流式生成、工具调用与审批")
    System_Ext(externalMcp, "外部 MCP 工具集", "Anki 同步、Notion 知识库导出等第三方工具集成")
    System_Ext(externalDict, "权威词典服务", "提供词汇词条、音标、例句等权威检索")

    Rel(learner, studyStudio, "通过 Web (HTTP/WS) 或桌面端交互", "WebSocket / JSON")
    Rel(studyStudio, acpRuntime, "派发 Agent 任务与消费流式事件", "IPC / JSON-RPC / WS")
    Rel(studyStudio, externalMcp, "调度外部集成能力", "MCP 协议")
    Rel(studyStudio, externalDict, "查词与例句拓展", "REST API")
```

---

## 二、系统容器架构 (C4 Container Diagram)

```mermaid
C4Container
    title LexDistill - 容器与子系统图 (Level 2)

    Container_Boundary(c_client, "客户端层 (Client Layer)")
        Container(web_app, "Web 学习客户端 (apps/web)", "React 19, TypeScript, Vite, Tailwind, shadcn/ui", "展示学习卡片、答题界面、实时批改结果、错题本与优势/缺陷能力雷达")
        Container(desktop_shell, "桌面端外壳 (apps/desktop)", "Tauri v2 (Rust)", "包装 Web 产物，提供原生系统托盘、本地文件缓存与系统级快捷键")
    Container_Boundary_End()

    Container_Boundary(c_gateway, "服务端调度中枢 (Agent Gateway - apps/gateway)")
        Component(session_mgr, "Session Manager", "TypeScript", "管理连接生命周期、认证鉴权与学习者交互上下文")
        Component(context_bldr, "Context Builder", "TypeScript", "提取题干、答题结果、当前弱项标签组装 Context Snapshot")
        Component(agent_router, "Agent Router", "TypeScript", "四级路由 (DIRECT / FAST / REASONING / AGENT)")
        Component(tool_router, "Tool Router", "TypeScript", "调度 Client / Server / MCP 工具并做权限管控")
        Component(event_router, "Event Router", "TypeScript", "规范化双向 WebSocket 事件流")
    Container_Boundary_End()

    Container_Boundary(c_core, "核心领域引擎 (Domain Core Packages)")
        Component(learner_core, "Learner Core (packages/learner-core)", "TypeScript", "学习者画像、薄弱项统计、做题记录、错题本生命周期与 FSRS 算法")
        Component(agent_core, "Agent Runtime Contracts (packages/agent-runtime/src/contracts)", "TypeScript", "统一 AgentAdapter, AgentSession, AgentEvent 纯抽象")
        Component(tool_core, "Tool Core (packages/tool-core)", "TypeScript", "统一工具契约、Zod Schema 与权限定义")
    Container_Boundary_End()

    Container_Boundary(c_adapters, "Agent 适配器层 (Adapter Layer)")
        Component(acp_adapter, "AcpAdapter (packages/agent-runtime/src/adapters/acp)", "TypeScript", "基于 @yitom/acp-client 对接 codex-native / claude / opencode 等多运行时 ACP 会话与 MCP Tool Bridge")
    Container_Boundary_End()

    ContainerDb(db, "持久化存储 (Database)", "SQLite", "存储用户档案、熟练度指标、答题记录、错题记录与卡片状态")

    Rel(web_app, session_mgr, "建立长连接与数据交互", "WebSocket & HTTP")
    Rel(desktop_shell, web_app, "嵌入渲染", "Webview")
    Rel(session_mgr, context_bldr, "请求装配上下文", "In-Process")
    Rel(session_mgr, acp_pool, "按 runtimeId 复用会话", "AcpAdapterPool")
    Rel(acp_pool, acp_adapter, "派发 Agent 任务", "AgentAdapter 接口")
    Rel(acp_adapter, tool_router, "经 MCP Bridge 执行 Tool Call", "ToolRouter 接口")
    Rel(tool_router, web_app, "转发 Client Tools (如高亮)", "WebSocket")
    Rel(tool_router, learner_core, "执行 Server Tools (如记错题)", "In-Process")
    Rel(learner_core, db, "读写学习者数据与错题本", "Repository 模式")
```

---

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
   - 数据库操作全部封装在 `packages/learner-core` 的 `LearnerRepository` 接口之后。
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

1. 导师请求带入当前题目、课文或技能摘要。[回合处理](../apps/gateway/src/runtime/handlers/turn-handlers.ts) 通过 ACP 执行。当前暂停向模型传递上游学情画像。
2. 普通客观题经 [HTTP 作答接口](../apps/gateway/src/modules/practice/http/answer-routes.ts) 提交，由服务端依据已保存题目判分。教材与题库入口按各自作答快照处理。
3. [教材主观题批改](../apps/gateway/src/modules/practice/application/textbook-grading.ts) 绑定作答和评分任务，校验工具回执。无有效评分的失败任务保留未评分状态。
4. 学习结果以提交成功为准。聊天文本、模型建议和运行时追踪不能直接替代正式作答。复习评分由服务端计算并在事务内写入排程和活动。

## 五、工具执行边界

[工具目录](../apps/gateway/src/runtime/router/tool-catalog.ts) 选择可见工具，执行时还需核对会话归属、参数、权限与业务写入条件。[会话 MCP 桥](../apps/gateway/src/runtime/mcp/session-tool-bridge.ts) 让 ACP 引擎调用已注册的会话工具。[ToolRouter](../apps/gateway/src/runtime/router/tool-router.ts) 的通用 EXTERNAL 分支目前返回 E_MCP_NOT_IMPLEMENTED，两条路径不可混同。工具注册与测试要求见 [运行时文档](agent-runtime.md#工具注册与验证)。
