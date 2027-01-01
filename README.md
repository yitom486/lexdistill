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

### GPUI 自由作答

在空白问答页打开「AI 导师」→「自由作答 · 离线试练」。英、日、韩各有三道咖啡店对话示例。也可以先让导师生成一组随堂练习，在题组下点「自由作答」，不看选项直接写。每题可逐步查看两条提示，点「对照参考」查看参考表达与讲解。自由作答与选择题进度独立，不自动判错或写入成绩。切题、返回和收起面板会保留当前对话中的练习输入，退出后不恢复。

需要反馈时点「导师点评」。应用只把本题和你的回答放进可编辑草稿，使用当前导师与对话配置，按 Enter 或点发送后才请求模型。草稿已有内容时会提示先处理。发送后的内容按当前临时或长期对话设置处理。

### GPUI 今日练习

在首页选择「今日推荐」或「AI 热身」，也可以在导师问答中输入「今天练什么？」并按回车。本机按当前账号和语种挑选材料，依次考虑近 30 天的随堂薄弱点、近 30 天未解决的题库错题、近 7 天最后一次评分为「重来」的卡片，以及最近 20 次查词中完整命中至少两次的词条。每类最多一项，合计最多三项。没有合适记录时提供日常场景热身。

核对预览中的材料和导师配置，可选择「先编辑」或「发送并生成 3 题」。直接发送前应用会再次核对学习记录。已有草稿不会被覆盖。导师返回有效题组后，可选择以下任一方式逐题核对、查看解析并重练错题。随堂作答不计入题库成绩，也不会代替卡片评分。

- **开始并记录**。每次核对后在本机保存主题、考点、题组标识与指纹、所选项序号、首答与最新对错、尝试次数和时间。练习记录不另存对话正文、题干、选项文字或解析。清空对话后记录仍保留。要继续原题，请保留长期对话，重新打开同一题组并选择「开始并记录」，可从第一道未答题继续，已完成的题组直接显示小结。应用异常退出后，如未自动打开原对话，可在导师面板选择「长期对话」。
- **仅本次**。不读写这组题的本机作答记录，不影响已有记录和对话本身的保存方式。

已记录的练习完成后，点小结里的「下一组」即可预览建议，点「返回」可继续重练本组错题。预览时不请求模型。系统按当前账号、语种近 30 天的表现安排三道题，调整原因会显示在预览中。可点「先编辑」自行调整。

- 同一考点在多组首答出错，或上组至少两题首答出错且仍有薄弱点时，三道题只练一个考点，按辨认、对比、应用逐步推进。
- 最近两组完整练习首答全对，且没有待巩固考点、近期未解决的题库错题和待回忆卡片时，建议用更复杂的语境练习。上组重练后答对的，优先保持难度、换个情境。未完成的题组不计入这两组，重练不改变首答。
- 当天已达到答题目标或完成每日目标时，优先轻量回顾，只选一项材料。

「今日推荐」按最近 30 天内核对过的题目统计。同一语种下，主题和考点名称都相同时归为一项，优先巩固在不同题组中多次首答出错的考点。同一道题重练多次只算一组，最近一组中该考点全部答对后退出推荐。30 天是统计范围，记录不会到期自动删除。「学习记忆」只显示随堂汇总，选择填入草稿并发送后导师才会收到这份汇总。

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

- 英语 [Open English WordNet 2025](https://en-word.net/)（CC BY 4.0，源自 [Princeton WordNet](https://wordnet.princeton.edu/license-and-commercial-use)）
- 日语 [JMdict_e](https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project)（© James William Breen 与 EDRDG，遵循 [EDRDG 许可](https://www.edrdg.org/edrdg/licence.html)及 CC BY-SA 4.0，OJAD 仅允许用户主动打开深链，禁止爬取）
- 韩语 [Kengdic](https://github.com/garfieldnate/kengdic)（Joe Speigle，garfieldnate 维护，按 [MPL 2.0](https://www.mozilla.org/MPL/2.0/) 或 LGPL 2.0 及以上版本使用）

GPUI 在「本地查词」中按语种下载，或选择对应的原始文件安装。三份词典均保留英文释义，每条最多取四个释义。JMdict_e 可在同一位置更新，请定期获取新版本。

GPUI 另提供可选的中文释义。在「本地查词」选择「下载三语包」，或从 [Kaikki 中文版](https://kaikki.org/zhwiktionary/rawdata.html) 获取 `raw-wiktextract-data.jsonl.gz` 并在中文维基词典一栏选择原压缩包。下载约 220 MiB，安装期间还要为临时文件和学习库留出空间。三语同时安装或更新，可分别停用。中文与英文词典独立列出，覆盖范围不同。原包不随应用分发，版本滚动更新，本机文件请自行确认来源。

在 GPUI「本地查词 → 管理词典」选择「更新三语包」，或重新导入原包，即可为旧版中文词典补充读音。日语优先显示词典标注的假名，韩语显示词典提供的实际读音和 IPA，例如 `국어` 的读音为 `구거`。部分词条没有标注。

- 查中文释义时，输入 `机场` 可在英语下找 `airport`。原词和活用优先，日语下查 `銀行` 会先找日语词头。要指定中文反查，用 `中：銀行` 或 `中:银行`。检索用 [simplecc 0.2.2](https://docs.rs/simplecc/0.2.2/simplecc/) 的内置 [OpenCC](https://github.com/BYVoid/OpenCC) 字典扩展繁简写法，保留释义原文。
- 选择「练查过的词」，或向导师输入「用最近查过的词出题」。应用从当前语种最近 20 次查词中优先挑出重复查过的词，最多 3 个。只选明确命中词头、读音或罗马字的记录，中文反查和模糊匹配不计入。核对预览后点「填入练习草稿」，可修改后再发送。

中文释义来自[中文维基词典贡献者](https://zh.wiktionary.org/wiki/Wiktionary:版权信息)，由 [Kaikki / Wiktextract](https://kaikki.org/) 提取，词典内容按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 使用。应用筛选英、日、韩记录，去除仅标注写法的部分记录，按词头、读音和词性合并去重，每条最多节选五项释义，保留简繁原文。词条详情提供原文链接。

新增静态数据、演示数据或规则时，必须登记到
`.studio-internal/STATIC-DATA-INVENTORY.md`（AGENTS.md §5）。
