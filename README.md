# LexDistill

> AI-native adaptive language learning studio for Japanese, English, and Korean.

从 [桌面版交接台账](docs/desktop-learning-plan.md#交接台账) 查看下一项任务、验收条件和验证记录。每完成一个子项就回写该表。[Agent 运行时](docs/agent-runtime.md) 说明 ACP 现状与 Pi Durable、Chord、Pi Telemetry 的评估边界。

仓库：<https://github.com/yitom486/lexdistill>

**当前开发版已移除 TypeScript/Bun 后端。** 桌面直接打开默认档案的本地学习界面，支持复习、技能画像、练习、词典和教材等。依赖旧 Gateway 的完整界面与部分 AI、语音和 PDF 能力暂不可用。已发布的 v0.4.0 不受工作区改动影响。开发测试请使用隔离档案。

[用户指南（发布版）](./docs/user-guide/README.md) · [当前能力与回归记录](docs/desktop-learning-plan.md#交接台账)

开发版在「本地复习 → AI 导师」提供临时文字对话。需要本机已安装 Codex CLI 并登录，首次发送时才启动。英、日、韩分别保留当前对话，收起面板后仍可继续回答。退出应用或新建对话会清空对应记录。暂不支持附件、学习工具和恢复旧对话。

## 仓库结构

- `apps/web` 和 `packages` 包含前端界面、交互和数据契约。
- `apps/desktop/src-tauri` 负责桌面窗口、文件授权、系统集成和命令适配。
- `crates/lexdistill-core`、`lexdistill-storage`、`lexdistill-runtime` 分别提供排程、SQLite 存储和本地学习服务。
- `crates/lexdistill-agent` 提供 TurnForge 会话、事件、审批和取消。独立运行测试不依赖界面或模型账号。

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

使用 Rust 和系统桌面依赖构建宿主。Bun 仍用于前端依赖、测试和发布工具。桌面运行时无需安装 Bun。

```bash
cargo test --locked --workspace --all-features
bun install --frozen-lockfile
bun run dev:desktop
```

```bash
bun run typecheck
bun run test:all
bun run build:web
bun run scan:vendor
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
bash scripts/check-native-agent.sh
```

### Linux 原生客户端试用

[GPUI 预览版安装、验签与切回说明](docs/gpui-preview.md)覆盖 Linux 和 Windows x64。学习设置里的“检查预览更新”仅查询预览渠道，安装前请核对签名。

GPUI 试用版与现有桌面版可以并存。正式安装和自动更新仍使用原客户端。试用包的命令是 `lexdistill-native`，源码运行可用 `cargo run --locked --manifest-path apps/native/Cargo.toml --` 替代该命令。

希望沿用旧版学习记录时，先结束旧客户端里正在进行的操作。**首次打开试用版前**，在终端依次执行下面三条命令。

```sh
lexdistill-native --check-desktop
lexdistill-native --prepare-desktop
lexdistill-native
```

第一条检查临时副本并清理。第二条从 `com.lexdistill.desktop` 复制学习库到新的 `com.lexdistill.native` 目录，在副本内升级并沿用主语种。已有试用目录会阻止覆盖。可以在第二、三条命令后都加 `--data-dir 新目录`，指定同一个尚未使用的路径。直接打开试用版会使用独立档案。

**两边的学习进度不会同步。** 长期 AI 对话、登录凭据和界面偏好保留在原客户端。切回时关闭试用版，从应用菜单打开原来的 LexDistill。若试用版出现黑屏，可从它的菜单操作选择“使用软件 OpenGL 打开”。

## 发布与自动更新

准备版本时，用 `bun run release:sync -- X.Y.Z` 同步工作区、Tauri、Cargo、锁文件和更新说明。提交到 `master` 会运行 CI。**推送正式标签 `vX.Y.Z` 会触发公开发布。** 首次发布和补发步骤见[发布操作手册](docs/engineering-runbook.md#桌面版本发布)。

自动更新使用 GitHub Releases 的签名 updater。首次配置时生成 Tauri signing key，将公钥内容写入
`apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`，并把私钥配置为 GitHub Actions secret：
`TAURI_SIGNING_PRIVATE_KEY`（如有密码，再配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）。私钥只保存在本机的 `.release-secrets/` 或 GitHub secret 中，绝不提交到仓库。

桌面端默认在启动时和运行期间每 6 小时检查更新。开启自动更新时，应用会在后台准备更新，正常关闭主窗口时安装。也可以在设置页关闭自动更新、手动检查或选择安装并重启。系统安装器可能要求授权，Windows 安装器可能重新打开应用。

更新缓存独立于学习库。只有当前版本的安装包与补丁基础一致且补丁更小时才使用增量下载。首次更新、跳版或清除缓存后可能需要完整包。已验签的目标包可以复用，增量下载或校验失败时可手动选择完整包。安装前会再次验证版本和签名。更新只替换应用。首次打开 0.2.1 的 v48 学习库前会在原目录保存校验过的备份，再原地升级。未识别的旧迁移记录会阻止打开，原文件保留。升级前仍建议在设置页备份学习数据库。

Windows x64 和 Linux x64 默认并行构建。先通过验签的平台可在对应的 GitHub Release 页面手动下载。两个平台的安装包和签名齐全，更新清单与增量补丁都通过校验后，才会切换 Latest 和自动更新。Apple Silicon Mac 可按需补发。

## 文档索引

- [工程规范](./AGENTS.md)
- [桌面版计划与进度](./docs/desktop-learning-plan.md)
- [Agent 运行时与旧版接入记录](./docs/agent-runtime.md)
- [学习者模型](./docs/learner-model.md)
- [产品章程](./docs/project-charter.md)

## 词典数据与署名

离线词典均为按需安装、不预装进 Git 或前端 bundle：

- 英语 Open English WordNet（CC BY 4.0，Princeton WordNet 署名保留）
- 日语 JMdict（EDRDG，CC BY-SA 4.0；OJAD 仅允许用户主动打开深链，禁止爬取）
- 韩语 Kengdic（CC BY-SA 3.0 / LGPL 2.0）

新增静态数据、演示数据或规则时，必须登记到
`.studio-internal/STATIC-DATA-INVENTORY.md`（AGENTS.md §5）。
