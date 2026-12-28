# Changelog

All notable changes to LexDistill are documented here. Release notes are reused by the GitHub Release workflow.

## [0.4.0] - 2026-12-28

### Rust 桌面版

- 默认档案的闪卡排程、学习记录和教材练习现在由 Rust 直接读写本机学习库。学习服务暂时连不上时，点「本地复习」就能继续学习，评分会保存在原来的学习库里。
- 英语、日语、韩语分别记录目标和进度。可以查看最近 28 天的学习历史，补记在应用外做的练习。技能画像会区分还没练过的技能和练过但答对率为零的技能。

### 教材与助教

- 在「本地教材」里离线完成选择、配对、排序和填空题。保存失败后重试原请求，不会重复记分。PDF 教材导入可接续已保存的章节。
- 桌面助教通过 Rust TurnForge 执行受支持的会话。改进中断、恢复和工具审批，修正历史消息时间显示。模型服务仍需单独配置和授权。

### 升级提示

- 从 0.3.x 升级前，建议先备份学习库并退出旧版。首次启动请使用完整模式，等学习库准备好后再进入「本地复习」。
- Windows x64 可选 EXE 或 MSI。Linux x64 请按发行版选择 DEB 或 RPM。

[本地复习和教材练习指南](https://github.com/yitom486/lexdistill/blob/v0.4.0/docs/user-guide/review.md)

## [0.3.2] - 2026-12-18

### 学习与答疑

- 在学习页直接追问当前题目。同一语种和题型可接着讨论，主聊天用专题统计和实际练习记录安排学习，不读取专题对话原文。
- 主导师可以从本地资料中找新例句，标明出处，出选择题或填空题。作答后提供反馈，重连后可以继续回答。按需检索新闻摘要。
- 复习计划结合到期目标和未来七天的安排。隔天换句填空与看选项、即时纠正分开统计，答题表现用于调整下一轮练习，辅助练习不写入正式成绩。

### 桌面更新

- 修复试卷识别取消或引擎意外退出时可能出现的未处理错误。未确认完成的识别结果会被丢弃。
- 改进会话恢复、工具权限和手动审批。Windows x64 和 Linux x64 的签名安装包齐备后即可通过应用检查更新。
- Windows 可选 EXE 或 MSI，Linux 请按发行版选择 DEB 或 RPM。升级前建议备份学习库，尤其是从 0.2.x 升级时，旧版复习排程不会迁移到 FSRS-6。

## [0.3.1] - 2026-12-18

### 复习安排

- 闪卡和假名练习改用 FSRS-6。评分时会考虑距离上次复习的时间、记忆稳定性和卡片难度。新学和遗忘的卡片可以在当天再次出现。
- 修复卡库较大时部分到期卡片没有出现在复习列表的问题。编辑卡面时保留复习进度。

### 桌面安装包

- 精简离线字体、桌面程序和内置服务，保留离线 PDF 解析与渲染。日语和韩语字体覆盖的字符与上一版一致。
- 聊天中的代码块使用精简的语法高亮包。未支持的语言仍显示代码原文。

### 升级提示

- 本版不迁移旧算法的复习排程。如有旧版学习记录，请在升级前备份学习库。
- Windows x64 可选 EXE 或 MSI，Linux x64 请按发行版选择 DEB 或 RPM。

## [0.3.0] - 2026-12-17

### 从一篇课文到一次测验

- 在「教材精读」中导入 PDF。AI 可以按需查阅同一份文件的目录、文字和页图，回看已提取的内容，补充遗漏。遇到无法确认的题目或答案，请对照原页复核。
- 「题库与测验」支持导入自己的题目、保存草稿、继续作答和交卷复盘。英语学习者可以先试离线阅读小测。
- 在「我的学情」查看学习记录，区分独立作答、使用帮助和不确定的回答。阅读与写作支持恢复草稿。
- 桌面端增加学习库备份、旧版数据迁移和更新校验。可用时下载增量更新。

### 安装与升级

- Windows x64 选择安装程序 EXE 或 MSI，Apple Silicon Mac 选择 DMG，Linux x64 按发行版选择 DEB 或 RPM。
- 从 v0.2.1 升级前，建议先备份学习库。首次打开新版时请等待迁移完成。
- 导入教材时，所选 AI 服务可能收到同一份 PDF 中其他章节的片段或页图。如只想处理指定页面，请先将这些页面另存为独立文件。

[题库与测验指南](https://github.com/yitom486/lexdistill/blob/v0.3.0/docs/user-guide/assessment.md) · [教材导入说明](https://github.com/yitom486/lexdistill/blob/v0.3.0/docs/textbook-pdf-file-flow.md)

## [0.2.1] - 2026-10-18

### 修复

- 桌面构建：`beforeBuildCommand` 改用 `--filter` 调用 Gateway sidecar 脚本。Tauri 在 `apps/desktop` 下执行该命令，原先的根级脚本名找不到，导致四个平台构建全部失败。
- 发布矩阵移除 macOS Intel：PDF 运行时清单没有 `darwin-x64` 构件，该平台不在交付目标内（见 `docs/pdf-bundled-runtime.md`）。
- 运行时目录补齐 `opencode-v2`（`@yitom/acp-client` 0.1.12 起提供）：前端目录、网关目录与相关断言对齐。
- 测试门禁：默认单测超时提到 20s，避免机器负载下 5s 超时误报。

## [0.2.0] - 2026-10-18

### 聊天界面统一

- 消息列表、输入区、顶栏状态、空态、会话历史、会话参数全部改由外部 SDK `@yitom/chat-ui` 提供（0.1.17 → 0.1.21），本仓只保留业务槽位与消息适配。
- 题目导师并入同一渲染栈：删除第二套手写气泡、滚动与流式实现，导师专属内容改走尾部插槽（工具证据、来源徽标、离线重发、逐条朗读、追问）。
- 桌面宿主外链改走系统浏览器，避免 webview 就地导航。
- 表单与状态表达统一：状态胶囊四档语义、单选式会话参数、通用空态与会话历史弹层。

### 平台与外壳

- 全面更名为 LexDistill：包名、桌面壳、sidecar、持久化路径与全套图标。
- 主题切换改为双帧同步，消除切换撕裂；桌面顶栏固定在所有浮层之上。

### 架构

- Agent 通路收敛为 ACP-only：移除 Codex 专用分支与死通道，网关按运行时池选择，批改与出题不再分叉。
- 界面拆分：Settings、Dictionary、MistakeSprint、TodayPlan、阅读、韩语、教材等工作台拆为独立模块；语义 CSS token 与 Base UI 原语落地。

### 依赖

- `@yitom/chat-core` / `@yitom/chat-session` / `@yitom/chat-ui` 0.1.21，`@yitom/acp-client` ^0.1.12。

## [0.1.2] - 2026-09-08

### Changed

- fix(desktop): reliably launch packaged gateway
- feat(shred): 教材拆行入库+四路写回即拆
- feat(layout): 版式信号接入标题分类
- feat(structure): mini模型标题分类分流+存档

## [0.1.1] - 2026-09-08

### Changed

- fix(desktop): use dynamic gateway ports and expose updater
- feat(db): v14教材shred表结构
- ci(release): publish stable Linux bundles
- ci(release): refresh platform runners and AppImage setup

## [0.1.0] - 2026-09-08

The first public desktop release of LexDistill.

### Added

- Japanese, English, and Korean learning tracks with a learner profile and daily goals.
- Japanese kana studio with hiragana/katakana practice, romaji input, confusion-aware repetition, and AI tutoring context.
- Adaptive practice, multi-dimensional grading, mistake sprints, learner radar, FSRS spaced repetition, and card drafting.
- Reading, writing, listening, pitch-accent, textbook, dictionary, and Anki workflows.
- AI tutoring through the provider-agnostic Agent Gateway with WebSocket streaming and offline fallbacks.
- TTS voice preferences, optional neural voice providers, and on-demand licensed offline dictionary packages.
- Tauri desktop packaging for Windows, macOS, and Linux with a local Gateway sidecar.
- Signed GitHub Releases with automatic update checks and updater artifacts.

### Data safety

- Learning data is stored in the application data directory, separate from the installed application bundle.
- Updates replace the application bundle only; user profiles, study records, cards, mistakes, preferences, and databases are retained.
- Database migrations are additive and the desktop settings panel provides a database backup action.
