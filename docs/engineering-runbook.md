# 工程运行手册（F0-1a）

> 执行纪律文档：门禁有效的前提是执行环境干净。本手册把历次偶发失败的
> 教训固化为流程，不涉及产品逻辑变更。

## 1. live-dev 互斥（AGENTS §7.4）

- 用户 live-dev（`bun --watch`／Vite HMR／`bun tauri dev`）运行时，
  保存 `apps/*/src/**` 必先声明（watch 重载掐流），分批小步保存，
  任务报告写明保存时间窗。
- `tsc -b` emit、`dist` 触碰不触发重载（已证伪杀流说），但仍建议错峰。
- Agent 常驻命令（test:all、E2E、探针）跑完确认进程退出，禁 detached runner。

## 2. 门禁执行顺序（固定）

1. scoped 相关单测 → 2. `bunx tsc -b --force` → 3. `git diff --check` →
   4. `bun run test:all`（全程 tee 留日志）→ 5. web build → 6. frozen。
2. 失败捕获：`tee <log> | Select-String -Pattern '^\(fail\)'`，首轮失败名
   必须落盘，禁止“重跑绿了就不管”——未捕获名的失败沿观测项记录。
3. 偶发单失败（首跑挂、重跑绿）处理：先查同期 live-dev 是否在跑、
   再看 Windows 文件锁／PDF native 耗时，最后才怀疑用例本身。

### 独立 Rust 运行时

从仓库根目录执行 `cargo test --locked -p lexdistill-runtime --features documents`。此命令只需要 Rust 工具链和原生编译环境，无需安装 JavaScript 依赖、Bun、Tauri 或桌面图形环境。去掉 `--features documents` 可单独验证基础学习和纯文本导入。测试在临时目录建库，使用合成材料，不读取实际用户档案。

运行完整服务测试用 `cargo test --locked -p lexdistill-runtime --features anki,documents,speech,tutor`。修改建库迁移、学习种子、模板或语音注册表时，一并检查[随包资源](../crates/lexdistill-runtime/resources)。旧 Gateway 的导出脚本已退役。桌面宿主选择档案路径，处理窗口、文件选择和授权。独立库测试不覆盖安装包和真实模型调用。

### 桌面 Agent 门禁

Linux 环境与完整步骤以 [CI](../.github/workflows/ci.yml) 为准。完成冻结依赖安装和 Web 构建后，运行 `bash scripts/check-native-agent.sh` 检查独立与 Tauri 宿主。已构建 GPUI 调试版时运行 `bash scripts/check-native-agent.sh --gpui`。两条命令使用受控的官方测试端，首次运行需要 crates.io 或预热缓存。

检查 Tauri 安装包需要 `dpkg-deb` 和 `bsdtar`。传入同一次构建的一个 DEB 和一个 RPM。[脚本](../scripts/check-native-agent.sh)解包到独立临时目录，检查桌面入口、旧运行时残留，并分别运行原生用例。

```bash
bundle=apps/desktop/src-tauri/target/release/bundle
bash scripts/check-native-agent.sh "$bundle"/deb/*.deb "$bundle"/rpm/*.rpm
```

安装验收须独立检查 DEB、RPM 等产物的摘要，使用无开发依赖的新档案验证离线复习、导师、重启与退出。单独记录真实服务登录、模型费用、平台与签名情况。

### AI 运维观测

在装有 Docker Compose 和 curl 7.71 以上版本的机器运行 `bash ops/ai-observability/check.sh`。它验证告警规则并在临时容器中启动 Collector、Prometheus 和 Grafana，检查 Grafana 健康状态后回收资源。无需模型登录。应用指标传输仍待验证，详见[本机观测手册](../ops/ai-observability/README.md)。

## 3. 孤儿进程检查（收尾必做）

- `tasklist /FI "IMAGENAME eq bun.exe"` 核对：只剩已知 live-dev 即正常；
  无名常驻、CPU 累计异常即孤儿，按 AGENTS §7 一键清理流程处理，
  **禁止盲 kill**（先对端口＋命令行＋启动时间）。
- 临时探针脚本跑完即删；Temp 日志注明批次前缀（如 `p31-`）。

## 4. 基线核对流程（实现批次前后各一次）

> 备份复核基线（F0-1a 实测）：隔离恢复须验证迁移 v1–v29 连续、
> integrity ok、取消零副作用、无 tmp 残留。版本号随迁移递增，
> 复核时以 `SCHEMA_MIGRATIONS` 末位为准重算期望值。

1. `git log --oneline -1` 记 HEAD；
2. `git status --porcelain` 与 owner 集（8M＋`domain/` 单文件＋`output/`）逐项比对，
   多一行即停；
3. 常驻进程列表记录；
4. 桌面版每完成一个子项就在 [交接台账](desktop-learning-plan.md#交接台账) 回写状态、日期、实现位置、验证结果和下一步。未验证项单列。临时日志可放在本机，但交接结论必须能随仓库传递。

## 5. 学情和题库 Beta 的复核

在独立检出目录运行。新环境先按 [CI](../.github/workflows/ci.yml) 安装 Linux 桌面依赖和指定的 Bun、Rust，再执行 `bun install --frozen-lockfile`。首次执行 `bun run test:prepare` 会准备测试用的 PDFium。桌面包还需单独准备随包运行库。不要把测试库或备份恢复到正在使用的学员目录。

以下是 Linux 上的复核命令。门禁依次执行，使用 Bash 的 pipefail 保留失败退出码。全量日志放在仓库外。默认测试不发起付费请求。

```bash
set -eo pipefail
unset LEXDISTILL_LUNA_PROBE
logs="$(mktemp -d)"
echo "$logs"
bun run test:prepare
bun test --timeout 25000 --path-ignore-patterns '**/dist/**' \
  assessment- assessment.integration.test.ts import-pool.test.ts practice-stage.test.ts reading-evidence-v1.test.ts \
  practice-history.integration.test.ts learning-analysis.test.ts isolated-text.test.ts \
  daily-pick.integration.test.ts daily-pick.dom.test.tsx language-goals.dom.test.tsx profile-goals.integration.test.ts \
  starting-point.integration.test.ts daily-warmup today-plan today-resume onboarding- \
  profile-language-sync.test.ts daily-plan.test.ts drizzle-learner-repository.test.ts practice-plan-repository.test.ts \
  adaptive-and-subjective-http.test.ts practice-generation-states.dom.test.tsx \
  migrations-catalog.test.ts schema-consistency.test.ts \
  shutdown-control.test.ts db-backup.test.ts 2>&1 | tee "$logs/assessment.log"
bun run typecheck
git diff --check
bun run test:all 2>&1 | tee "$logs/all.log"
bun run build:web
bun install --frozen-lockfile
bunx tsc --noEmit --skipLibCheck --target ES2022 --moduleResolution bundler --module ESNext --types bun scripts/updater-release.ts scripts/release-ci.ts scripts/collect-release.ts scripts/release.ts apps/gateway/scripts/smoke-sidecar.ts apps/gateway/scripts/build-acp-engine.ts apps/gateway/scripts/inline-import-pool.ts
bun run scan:vendor
bun run build:sidecar
bun run smoke:sidecar
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

CI 会在隔离检出目录中暂时移走根目录的 `node_modules` 再跑 sidecar 冒烟，结束后还原。共享开发目录不要做这个操作。通过冒烟只代表编译后的网关能在该环境启动、操作合成学习库、备份并退出。

### 首次学习与中途换目标

使用隔离的桌面测试档案。Linux 可用 `bun run --filter @lexdistill/desktop build --no-bundle` 生成本机 release 可执行文件。另设临时 HOME 和 XDG 目录，先让首页加载完再操作。

1. 选择英语、雅思、同时练习日常交流、中级。切到日语和韩语再切回，核对选择仍在。进入今日学习，核对首项精读和情境短练习。
2. 首答前暂停并退出。重启后从「调整目标」关闭同时练习日常交流，保存后继续。再次启动，核对原题、旧目标提示与新档案并存。检查计划 ID 不变，版本只随操作递增。
3. 用第二个空档案选择高级、日常交流。核对情境题优先，未掌握的课程单元仍保留。退出后对两份测试库执行 `PRAGMA integrity_check` 和 `PRAGMA foreign_key_check`，核对进程退出后清理临时目录。

### 错题跨日复测

用隔离档案导入同一考点、题型和难度的 9 篇不同材料。独立完成两组三题，各组至少间隔 24 小时。第一组错 1 题，第二组全对。再间隔一天独立重练该错题并答错。在「我的学情 → 分项进度」核对新材料跨天复现、原题仍错 1 道、推荐同组另 3 篇。按窗口再独立重练并答对，重启后核对已答对 1 道、新材料分母不变，旧的巩固推荐不可确认。若该分项仍有足够材料，检查换材料推荐的等待时间。

自动测试通过临时 SQLite 库设置时间，覆盖三语和间隔边界。真实随访要保留开卷与交卷时刻、帮助条件、首次材料和重做标记。切勿为测试修改学习者数据库或更改系统时钟。

### 换材料验证

用独立测试用户准备同一分项七篇不同的材料。先交一题，至少间隔 24 小时再开卷重做并独立答对。检查此刻不能确认未到期的换材料推荐。在下一次间隔满 24 小时后选择三篇未开卷材料，第一题答对、其余答错。重启后查看「分项进度」，验证重做已答对、换材料为 1/3，「查看换材料错题」定位第二题，推荐另外三篇且不含原文库已存同文。查看依据不应生成新试卷。

自动测试见 `practice-stage.test.ts`、`assessment-next.integration.test.ts`、`assessment-examples.integration.test.ts`、`assessment-transfer.dom.test.tsx`。高低档位分别核对同一历史，确认结果一致。不要将受控时间样本报告为真实学员随访。

### 单次定向练习

用隔离档案核对「我的学情 → 分项进度 → 预览定向练习」，对照首答、纠正、首对复测和换材料的分母，展开原始字段再关闭。核对没有新增模型任务、题目、试卷或评分。受控模型用 `assessment-focus.integration.test.ts` 与 `assessment-focus.dom.test.tsx` 核对预览与派发一致、语种切换、证据改变、缺失引用和入库后人工审核。真实模型需使用授权的合成样本单独验证，勿上传用户档案。

### 今日加练

使用隔离档案，准备自报独立错题、间隔一天的同题独立纠正和至少三篇同分项的新材料。再间隔至少一天回首页，核对预览不展示题目，确认后保存一题草稿并退出。重启续答提交，核对同卷回执、有效成绩、计划步数、暂停统计和换语种。用 `assessment-next.integration.test.ts` 和 `assessment-today.dom.test.tsx` 回归。

### 可选的真实模型复核

仅在已获用户授权、有可用的 ChatGPT 登录且接受消耗额度时运行。每条命令单独选择，测试使用合成数据，通过 `@yitom/acp-client` 的 `codex-native` 调用 `gpt-6-luna`、`low`。不要在全局导出变量或把登录目录、提示正文、答题原文写入日志。预期值与其他探针见[运行时说明](agent-runtime.md)。

```bash
LEXDISTILL_LUNA_PROBE=pdf-exam bun test --timeout 250000 --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=focus-ja bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=focus-ko bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=event-pairs bun test --timeout 600000 --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=quality-panel bun test --timeout 600000 --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=blind-check bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=material-batch bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=material bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=assessment bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=assessment-cancel bun test --path-ignore-patterns '**/dist/**' native-luna-assessment.test.ts
LEXDISTILL_LUNA_PROBE=cancel bun test --path-ignore-patterns '**/dist/**' native-luna-gateway.test.ts
LEXDISTILL_LUNA_PROBE=chapter-pair bun test --timeout 260000 --path-ignore-patterns '**/dist/**' native-luna-chapter.test.ts
LEXDISTILL_LUNA_PROBE=chapter-cancel bun test --timeout 260000 --path-ignore-patterns '**/dist/**' native-luna-chapter.test.ts
LEXDISTILL_LUNA_PROBE=pdf-exam-sidecar bun run smoke:sidecar
LEXDISTILL_LUNA_PROBE=pdf-exam-series-sidecar bun run smoke:sidecar
LEXDISTILL_LUNA_PROBE=pdf-exam-cancel-sidecar bun run smoke:sidecar
LEXDISTILL_LUNA_PROBE=material-sidecar bun run smoke:sidecar
LEXDISTILL_LUNA_PROBE=assessment-sidecar bun run smoke:sidecar
```

默认 `bun run smoke:sidecar` 离线检查内置引擎握手、锁定 SDK 版本、零建库和输入关闭退出。Linux 可用 `dpkg-deb -x "$deb" "$root"` 将本机构建解包到空目录，再为冒烟命令设置 `LEXDISTILL_SMOKE_DEB_ROOT="$root"`。同时设置 `LEXDISTILL_LUNA_PROBE=pdf-exam-sidecar` 会真实发送合成试卷第二页，验证待审答案 B、仅一次回执、页组恢复和备份。取消探针在观察到本轮隔离目录后等待 4 秒调用取消端点，需原请求和回执均确认取消且备份中没有待审题。时钟不能证明模型已生成文本。禁止使用真实学习库。解包运行不覆盖系统安装、签名和桌面交互验收。

连续探针 `pdf-exam-series-sidecar` 会在同一网关对合成 PDF 第二、三页各真实请求一次。每页单独预览和授权，再重放同一请求。备份须有两条完成记录、两个页组和两道待审题，答案为 B 和 C。对比新网关首次读取和同网关第二次读取，均需开启独立会话。系统文件缓存和网络状态未重置。

试卷成功探针会为子进程打开 `LEXDISTILL_IMPORT_TIMING=1`。依次核对模型选项读取、独立进程与会话建立、请求至终态、释放这四项毫秒值，每个新页组各出现一次。请求耗时包括图片准备、传输与模型响应，不能当作纯推理时间。计时日志不包含正文、路径、用户身份或凭据。回执重放不应产生额外记录。

智能导入回归从仓库根目录执行 `bun test --timeout 25000 --path-ignore-patterns '**/dist/**' toc-pdf-route.integration.test.ts textbook-import-flow.dom.test.tsx`。使用合成 PDF、受控模型、实际后台任务与临时 SQLite，另由 DOM 测试核对智能和专业入口。检查标题或页码不符时保留草稿，取消后晚到成功不启动，改换同路径文件时拒绝旧凭据，重复识别已有书不调用模型。桌面实机另行检查文件选择、亮暗主题、当前模型、原书页码和任务取消。

教材连续导入压测可从仓库根目录单独运行。参数依次为章数、槽数和每章等待毫秒数。使用临时库、本地 ACP 测试进程及真实 MCP HTTP 请求，不发给模型。

```sh
bun apps/gateway/src/modules/library/__tests__/chapter-soak.ts 500 3
bun apps/gateway/src/modules/library/__tests__/chapter-soak.ts 240 3 3000
```

脚本检查单连接、每章独立打开和关闭、旧端点拒绝、逐章内容、重开不重发及 SQLite 完整性。RSS 数组按首次、中点、采样峰值和末次排列，单位 MiB。网关在保存章节时采样，子进程在关闭会话时采样。覆盖合成文本导入，不能据此推断整本扫描教材或长时真实模型的内存上限。

教材探针单独运行。双章模式使用一个工作槽，验证独立地址、两次发现、两次清理、内容归属和重开后不重发。取消模式在首个工具写入暂存区时触发，重开后要求原请求已确认停止、无学习内容入库。另用 `bun test --timeout 25000 chapter-driver.test.ts chapter-recovery.integration.test.ts textbook-mcp-scope.integration.test.ts agentpool-failure-isolation.integration.test.ts runtime-options.test.ts` 验证断点、晚到回执与隔离。

每个 focus 探针用 3 份合成试卷，各发一次生成和一次不带答案的独立盲答。日语须聚焦换材料，韩语须聚焦首对复测，核对三项中文讲解、目标语题目与唯一答案。盲答一致仍留在待审区。

按次记录请求是否真的进入模型、停止和释放是否确认、回放有无重复写入、是否新增聊天或待审题。HTTP 失败须记错误码和发生步骤，不得自动补发。真实模型未运行时保留跳过状态。

### 核对默认跳过的用例

先从全仓报告提取唯一的测试名，和以下独立测试中实际通过的名称逐项匹配。不要把同文件中的常规用例重复相加。以下是 2026-12-17 Linux 候选的 28 条，数量随源码变化。每次只给单个进程设置开关。只有第一组不需要网络，新闻组不使用模型，原生各组沿用上文的授权和隔离约束。

| 组别 | 单次运行方式 | 本次匹配 |
|---|---|---|
| 窗口 | `LINGUA_WINDOW_CHROME_CHILD=1 bun test --path-ignore-patterns '**/dist/**' desktop-window-chrome.dom.test.tsx`。默认主进程也会检查此子进程退出码 | 4 |
| 公开新闻 | `LEXDISTILL_LIVE_NEWS=1 bun test --timeout 250000 --path-ignore-patterns '**/dist/**' news-rss.test.ts reading-review.integration.test.ts` | 4 |
| 能力声明 | 按[运行时说明](agent-runtime.md)执行 `audio`。记录初始、切换后和恢复后的声明，提示数须为零 | 1 |
| PDF 试卷 | 单独执行上方 `pdf-exam`，核对仅第二页、卷面键、待审与回执重放 | 1 |
| 事件与时刻归属 | `event-pairs` 含 6 次隔离请求。每种语言的两题共用一段材料和选项，其中一题问有明确时间的动作，另一题问关联动作。分别预期一致和依据不足 | 1 |
| [多语题目评测](learning-evaluation.md) | 单独运行上方 `quality-panel`，一次包含 12 次原生请求。仅需离线回放时运行 `bun run --silent eval:learning report` | 1 |
| 分项定向 | 单独运行上方 `focus-ja` 和 `focus-ko` | 2 |
| 原生文本 | 同表中分别执行 `blind-check`、`material`、`material-batch`、`assessment`、`assessment-cancel`、`cancel`、`resume`、`vocabulary`、`lesson`、`chapter`。其中 lesson 含两项 | 11 |
| 应用工具恢复 | `LINGUA_ACP_SPIKE=1 bun test --timeout 250000 --path-ignore-patterns '**/dist/**' acp-resume-spike.test.ts`，核对原线程和新端点实际调用 | 1 |
| 专用原音 | 明确授权使用支持原音的模型后分别运行 `voice` 和 `voice-dialog`。合成数字需要 Linux Flite SLT 和 Python 3 | 2 |

在 Ubuntu 和 Fedora 各自的全新临时环境，安装测试包后可断网运行。关闭应用后再对照试验档案和备份，要求 `PRAGMA integrity_check` 返回 `ok`，`PRAGMA foreign_key_check` 返回零行。同一版本重装后、启动前先对照文件摘要。启动后逐表双向比对，区分档案更新时间、首次创建的内置模板和正式学习记录。版本迁移另查迁移账本、原题、原答、判分和仅存本机的内容。不要以同版本重装代替签名升级。

### 桌面安装与恢复

- 在专用临时档案里从上一版学习库启动。按[题库与测验](user-guide/assessment.md)验证开卷不泄露答案、草稿重启、交卷重放、争议移除和恢复、文件导入、大纲审核、复测时间及离线换轨。
- 从 v011 副本升级至 v012，核对原模型回执不变、页组表初始为空。用合成试卷验证改名重开、备份恢复、重复请求和跨学员隔离。重叠页不可自动提交。确认停止未获回执时重新预览有明确警告，未经重新确认不能重发。专项运行 `bun test --timeout 25000 assessment-pdf.integration.test.ts assessment-pdf.dom.test.tsx migrations-catalog.test.ts schema-consistency.test.ts profile-goals.integration.test.ts`。
- 从 v010 副本升级至 v011，确认原有试卷与评分回执保留，原文库初始为空。保存同一来源的两版合成原文并重开，按分类检索旧版，单独预览一段，再加入两段，中间留一条合成备注。核对备注未进入发送预览，移除一段须重新确认。核对全文、备份和学情记录。复测时分开验证提前开卷和相隔 24 小时后开卷。在分项进度预览下一组，核对题量不足、失效推荐、明确确认后才开卷。
- 使用 v009 档案的副本升级至 v010，检查旧写作回执保留、学情不回填。新建一题，确认所选模型和深度。在明确授权后用合成译文提交两次，核对一条完成回执和一条评分来源。重开、换语种并核对「全部作答依据」。验证只查回执不再派发模型任务。用例不得发送真实学员材料。
- 按[数据库备份与恢复](db-backup-recovery.md)将**单个**备份文件复制到另一份空白档案。先比对所有用户表、迁移、完整性和外键，再启动并核对原答、草稿与历史。记录 WebView 暂存和数据库草稿的区别。
- 隔离根上借用宿主 GTK / WebKit 的安装验证与全新机器、签名升级、录音硬件和系统权限验收分别记录。合成学习记录只验证算法口径，真实学习效果需要独立随访。

### Linux 录音复核

1. 在空白测试档案中启动安装版。构建后运行 `dpkg-deb -f 包名.deb Depends` 和 `rpm -qp --requires 包名.rpm`。除了 GTK、WebKitGTK，deb 声明 `gstreamer1.0-plugins-base` 和 `gstreamer1.0-plugins-good`。Fedora RPM 对应 [base 的采样转换](https://packages.fedoraproject.org/pkgs/gstreamer1-plugins-base/gstreamer1-plugins-base/fedora-44.html)和 [good 的 Pulse 输入](https://packages.fedoraproject.org/pkgs/gstreamer1-plugins-good/gstreamer1-plugins-good/fedora-44.html)。在单独的测试环境使用 `gst-inspect-1.0 audioconvert` 和 `gst-inspect-1.0 pulsesrc` 检查。以桌面采样和释放为准，单凭插件清单无法验收。
2. 运行 `bun test --path-ignore-patterns '**/dist/**' pitch-analyze.test.ts mic-recorder.test.ts r08-closure.dom.test.tsx ChatComposer.dom.test.tsx pronunciation-import-states.dom.test.tsx`，再用 `bun scripts/ops/verify-coach-recorder.ts` 检查 Chrome 临时档案中的手动录制、丢弃、自动截止、WAV 编码与三次音轨释放。后者需要 google-chrome，使用虚拟设备，不调用模型。
3. 在不连接系统麦克风的私有 PipeWire 会话中使用测试音源。通过另一采集进程确认所选设备和频率，不能仅凭配置值。首次点击录音，检查拒绝、15 秒无响应和允许三条路径。若 WebKit 复用许可，在新窗口重新检查。日语跟读分别注入 440、220、300 Hz。首个信号不可给出约 220 Hz 的错误结果，后两次应在对照栏显示相应读数。另测取消和换词。
4. 在设置中确认电平变化和 30 秒自动结束。在支持音频的助教中分别手动结束、自动结束、丢弃、录音中关闭面板。通过 `pw-link -l` 核对每次结束都释放 WebKit 输入；未经授权不得点击发送。关闭应用后检查桌面、网关和临时音频服务已退出。硬件、系统隐私权限、教师标注与跨平台安装单列，不由虚拟输入代验。

## 桌面版本发布

**首次发布。** 推送 `vX.Y.Z` 标签会触发 **Publish LexDistill**。只准备版本时，提交版本文件和更新说明，保留待发布的提交 SHA，先不推送标签。

- 如果尚未提交新版本号，确认发布后，在已同步且工作区干净的 `master` 运行 `bun run release -- X.Y.Z`。脚本同步版本和锁文件，执行本地检查，提交版本改动并原子推送主分支和标签。
- 如果版本号、锁文件和更新说明已提交，重复执行上面的命令会因没有版本变更而停止。核对目标提交属于 `origin/master`、版本与更新说明相符、同一 SHA 的主分支 CI 已通过、本地及远端均无同名标签。确认发布后，在该 SHA 上创建附注标签 `vX.Y.Z`，仅向 `origin` 推送该标签。

**核验与补发。** 在 GitHub Actions 手动运行 **Publish LexDistill** 时选择 `master`，填写已存在的稳定版标签，例如 `v0.3.0`。构建始终检出该标签的提交。补发时不移动标签。有草稿或已上传的文件时，建议先用默认的 `verify` 检查。

| operation | 行为 |
| --- | --- |
| `verify` | 只读检查已有文件、签名、版本号、平台和文件名。不会申请桌面构建机或改动发布。 |
| `resume` | 验证并发布已有完整平台的文件，无需重编。只适用于草稿和本工作流标记的待补全版本。 |
| `desktop` | 并行启动 Windows 和 Linux。推送正式标签时默认选择这两个平台。 |
| `windows`、`linux`、`macos` | 只构建指定平台。Apple Silicon 仅在明确选择 `macos` 时调度。 |

只复用同仓库、同提交、主分支 push 触发的 `ci.yml` 成功记录。正在运行时等待，失败后先修复或重跑原 CI，再运行发布流程。小版本也要更新工作区和 Bun、Cargo 锁文件。主分支 CI 缓存以平台架构和依赖锁为键，PDF 只缓存原压缩包，每次复用前重算固定 SHA-256。Rust 编译依赖按构建平台复用。

构建任务只读仓库，签名后把文件作为 Actions 产物保留三天。独立发布任务串行写入同一个 GitHub Release，上传前验证每个平台所有所需文件，逐一验证更新包的 minisign 签名。DMG 为手动安装介质，macOS 更新包使用签名的 app.tar.gz。重跑上传只跳过内容一致的已有文件，冲突时停止。上传中断时优先重跑发布任务，复用同一运行中的构建产物，避免因重新构建改变文件摘要。完整发布不允许覆盖。

Windows 和 Linux 两个默认平台的签名文件齐全、更新清单与差分核验通过后切换 Latest。仅有一个默认平台时可先下载，自动更新仍使用上个版本。缺少 macOS 时清单不提供该平台，旧 Mac 客户端可能提示找不到更新目标。补发时使用同一标签和原差分基线，重新验证签名与差分。只有新增 macOS 条目且其余清单逐字节不变时，才允许更新现有 latest.json。安装包和签名始终不可覆盖。

在 Linux 上安装 `minisign`、`zstd` 后，使用 `bun test scripts/release-*.test.ts` 运行签名、增量还原及策略测试。运行 `actionlint` 校验工作流。
