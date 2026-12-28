# LexDistill

> AI-native adaptive language learning studio for Japanese, English, and Korean.

从 [桌面版交接台账](docs/desktop-learning-plan.md#交接台账) 查看下一项任务、验收条件和验证记录。每完成一个子项就回写该表。[Agent 运行时](docs/agent-runtime.md) 说明 ACP 现状与 Pi Durable、Chord、Pi Telemetry 的评估边界。

仓库：<https://github.com/yitom486/lexdistill>

LexDistill 是一个面向多语种学习的自适应学习工作室：提供 FSRS 闪卡、靶向自适应出题、主观题多维批改、
错题本攻克流转、学情画像雷达。默认桌面档案通过 Rust 读写本机 SQLite 学习库，支持离线复习、教材学习、阅读组题、练习计划与规则估分。完整模式通过桌面内置的 Rust TurnForge 进程运行模型会话。Agent Gateway 负责调度、MCP 工具、实时传输和音频合成，复用 Rust 的会话归属与学习数据处理。详见[模型接入边界](docs/agent-runtime.md#模型接入边界)。数据库迁移见 `packages/storage-sqlite`。模型会话和运行日志不作为学习记录。

**产品策略：桌面端是完整产品形态，提供本地学习数据与 Agent 辅导。**浏览器运行态用于共享界面的开发、预览和调试，不是必须独立发行的产品。Android 是后续轻量伴随端方向，首期不要求手机本地运行 Agent / ACP；远程 AI、离线与跨设备同步方案留待 Android 排期前决策。

顶层协作原则见 [`AGENTS.md`](./AGENTS.md)。

[用户指南](./docs/user-guide/README.md) · [做第一张闪卡](./docs/user-guide/start.md) · [复习和订正错题](./docs/user-guide/review.md)

学习服务启动失败时，默认档案可以点「本地复习」。也可给桌面可执行文件加上 `--review-only` 参数，直接复习到期卡片，启动时不运行 Gateway。详见[本地复习说明](./docs/user-guide/review.md#学习服务连不上时如何复习)。

## 仓库结构

```text
apps/
  web/        React 19 + Vite + Tailwind 共享学习界面（浏览器开发/预览端口 3000，供桌面端复用）
  gateway/    Agent Gateway：HTTP、WebSocket、MCP 和领域调度（默认端口 8080）
  desktop/    Tauri v2 桌面壳（frontendDist 复用 web/dist，完整模式以 sidecar 拉起 Gateway）
crates/
  lexdistill-agent/    TurnForge 原生会话、流式事件、审批与取消
  lexdistill-core/     独立 Rust FSRS 排程
  lexdistill-storage/  SQLite 复习队列、评分事务、快照与回放
packages/
  shared/         Result/BusinessError、ID/时间、logger 门面
  protocol/       WS 信封/事件 + Zod 契约（题目、批改、计划、阅读、词典…）
  learner-core/   日计划、学习者画像与错题生命周期
  learning-algorithms/  FSRS 等学习算法
  storage-sqlite/ 表结构、迁移和持久化实现
  agent-runtime/  Agent 契约、审批策略、会话控制与 ACP 适配器
  tool-core/      Tool 契约、权限分级、ToolRegistry
docs/           架构、协议、学习者模型、MVP 路线等正式文档
```

## 聊天界面（外部 SDK）

Agent 对话面板不在本仓实现：消息列表、输入区、顶栏状态、空态、会话历史与会话参数由
`@yitom/chat-ui`（当前 `0.1.21`）提供，本仓只保留业务槽位、消息适配与壳层。

```css
/* apps/web/src/index.css：形态与动效随包走 */
@import "@yitom/chat-ui/styles.css";
```

- 分工、插槽与升级流程：[`docs/chat-ui-integration.md`](./docs/chat-ui-integration.md)
- SDK 自身文档：<https://github.com/yitom486/montree-chat>

## 快速开始

前置：Bun（见 `bun.lock`）、Node 类型；桌面端另需 Rust 工具链（`cargo`）。

```bash
bun install
bun run dev:gateway   # Agent Gateway（http://localhost:8080，/ws）
bun run dev:web       # 学习客户端（http://localhost:3000）
bun run dev:desktop   # Tauri 桌面壳（自动拉起 Gateway sidecar）
```

常用命令：

```bash
bun run typecheck   # 全仓严格类型检查（tsc -b），提交前必须零报错
bun run test:all    # 唯一正式门禁：先准备 PDF 测试运行时，再跑全 workspace 测试（排除 dist）
bun --filter @lexdistill/web build   # Web 生产构建
bun run build:sidecar                  # 编译 Tauri Gateway sidecar
bun run release:sync -- 0.1.0          # 同步所有包、Tauri、Cargo 与 Changelog 版本
bun run release -- 0.1.0               # 校验、提交、打 tag 并推送，触发 GitHub 多平台发布
```

## 发布与自动更新

在已同步的干净 master 分支运行 `bun run release -- X.Y.Z`。脚本同步工作区版本、Bun 与 Cargo 锁文件及发布说明，通过本地检查后原子推送主分支和本次标签。发布工作流按提交核对主分支 CI，等待进行中的验证，拒绝失败记录。找不到记录时对标签提交运行完整验证。

自动更新使用 GitHub Releases 的签名 updater。首次配置时生成 Tauri signing key，将公钥内容写入
`apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`，并把私钥配置为 GitHub Actions secret：
`TAURI_SIGNING_PRIVATE_KEY`（如有密码，再配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）。私钥只保存在本机的 `.release-secrets/` 或 GitHub secret 中，绝不提交到仓库。

桌面端默认在启动时和运行期间每 6 小时检查更新。开启自动更新时，应用会在后台准备更新，正常关闭主窗口时安装。也可以在设置页关闭自动更新、手动检查或选择安装并重启。系统安装器可能要求授权，Windows 安装器可能重新打开应用。

更新缓存独立于学习库。只有当前版本的安装包与补丁基础一致且补丁更小时才使用增量下载。首次更新、跳版或清除缓存后可能需要完整包。已验签的目标包可以复用，增量下载或校验失败时可手动选择完整包。安装前会再次验证版本和签名。更新只替换应用。首次打开 0.2.1 的 v48 学习库前会在原目录保存校验过的备份，再原地升级。未识别的旧迁移记录会阻止打开，原文件保留。升级前仍建议在设置页备份学习数据库。

默认并行构建 Windows x64 和 Linux x64。已验签的平台可先在 GitHub Releases 对应版本页手动下载，Apple Silicon Mac 可按需补发。三平台齐全并通过校验后才切换 Latest 和自动更新清单。详见[发布操作手册](docs/engineering-runbook.md#桌面版本发布)。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `GATEWAY_PORT` | `8080` | Gateway 监听端口 |
| `STUDY_STUDIO_DB` | 仓库根 `lexdistill.db` | SQLite 库路径（桌面端由壳指向应用数据目录） |

## 脚本说明

仓库根 `scripts/` 存放跨包门禁和发布工具。各包的构建、导入和测试脚本随包维护。

| 脚本 | 位置 | 用途 |
| --- | --- | --- |
| `bash scripts/check-native-agent.sh` | [桌面 Agent 门禁](docs/engineering-runbook.md#桌面-agent-门禁) | 用受控 CLI、真实 MCP 与编译后的桌面宿主验证会话和任务 |
| `sidecar:build` | `apps/gateway/scripts/build-sidecar.ts` | `Bun.build compile` 产出桌面端 Sidecar 到 `apps/desktop/src-tauri/binaries/`（gitignored；当前 Windows x64 文件约 111 MB，含 `bun:sqlite`；Android 不在现有构建目标内） |
| `dictionary:import:oewn` | `apps/gateway/src/scripts/import-oewn.ts` | Open English WordNet 离线导入（默认 dry-run，`--apply` 才写库） |

## 文档索引

- 协作铁律：[`AGENTS.md`](./AGENTS.md)（业务↔厂商解耦、Gateway 边界、ContextSnapshot、Result 模式、测试标准）
- 系统架构：[`docs/architecture.md`](./docs/architecture.md)
- 聊天界面接入：[`docs/chat-ui-integration.md`](./docs/chat-ui-integration.md)
- 通信协议：[`docs/protocol.md`](./docs/protocol.md)
- Agent 运行时：[`docs/agent-runtime.md`](./docs/agent-runtime.md)
- 学习者模型：[`docs/learner-model.md`](./docs/learner-model.md)
- [产品章程](./docs/project-charter.md) · [桌面版计划与进度](./docs/desktop-learning-plan.md) · [早期 MVP 记录](./docs/mvp-roadmap.md)
- Gateway 领域迁移基线：[`docs/gateway-g0-baseline.md`](./docs/gateway-g0-baseline.md)

## About

LexDistill 将学习者模型、课程资产和 Agent 能力组合成一个可扩展的学习闭环：

- **Adaptive practice**：根据技能熟练度和近期错误动态安排练习；
- **Spaced repetition**：使用 FSRS 管理词汇、语法和混淆句型卡片；
- **AI tutoring**：通过 Agent Gateway 提供流式讲解、批改、诊断和练习生成；
- **Learner-first**：学习记录、错题、卡片和学情指标以 SQLite 为唯一事实源；
- **Provider-agnostic**：模型接入统一经过 Agent 契约，运行时适配器处理 Codex App Server 和标准 ACP 协议；
- **桌面优先**：Tauri 桌面端是完整产品，复用 React 界面；Android 作为后续轻量伴随端评估，不要求本地 Agent。

GitHub 项目简介（About）：

> LexDistill — adaptive, AI-native language learning studio for Japanese, English and Korean. FSRS spaced repetition, targeted practice, learner modeling, and a provider-agnostic ACP Agent Gateway. Tauri desktop.

`.studio-internal/`（gitignored，不进公开仓库）为实现期内部沉淀：静态数据登记、
AI Native 运行时设计、目标语种 UI 壳层、词典选型与各阶段计划。

## 词典数据与署名

离线词典均为按需安装、不预装进 Git 或前端 bundle：

- 英语 Open English WordNet（CC BY 4.0，Princeton WordNet 署名保留）
- 日语 JMdict（EDRDG，CC BY-SA 4.0；OJAD 仅允许用户主动打开深链，禁止爬取）
- 韩语 Kengdic（CC BY-SA 3.0 / LGPL 2.0）

新增静态数据、演示数据或规则时，必须登记到
`.studio-internal/STATIC-DATA-INVENTORY.md`（AGENTS.md §5）。
