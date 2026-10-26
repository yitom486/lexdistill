# 技术债清理计划（2026-10）

> 执行对象：负责落地的编码 agent。每个任务独立成一个 commit（或一个 PR），按阶段顺序执行。
> 标注 **【需批准】** 的任务，先把方案交给用户，批准后再动手；其余任务已授权，直接完成。

## 通用约束

- 遵守 [AGENTS.md](../AGENTS.md)：只改任务范围内的内容，不顺手重构，不改业务行为。
- 每个任务完成后必须通过门禁：`bun run typecheck` 和 `bun run test`。失败就修，修不了如实报告，不跳过测试。
- 删除前先 `git grep` 确认没有引用（包括 `package.json` scripts、`.github/workflows`、`scripts/`、文档中的命令）。knip 结果只是线索，不是证据。
- 纯搬迁/删除类任务不允许混入逻辑改动；commit message 写明“行为不变”。
- 复查工具：`bunx --bun knip@5 --no-progress --reporter compact`（仓库目前没有 knip 配置，不要为此新增配置文件）。

## 基线（2026-10-26 实测）

| 指标 | 数值 |
|---|---|
| 业务代码（.ts/.tsx/.rs，不含测试） | ~11.5 万行 |
| 测试代码 | ~4.9 万行 |
| knip 未使用文件 / 依赖 / 导出 | 22 / 6 / ~280 |
| 超过 300 行的非测试 `.tsx` | 7 个（`App.tsx` 545 行） |

---

## 阶段 1：清理死代码（低风险，已授权）

### 1.1 删除未引用的前端文件
已人工确认无任何引用：
- `apps/web/src/components/DailyTaskProgressBar.tsx`
- `apps/web/src/components/agent-chat/use-chat-scroll.ts`
- `apps/web/src/hooks/useGateway.ts`（注意不要和 `useAgentGateway.ts` 混淆，后者在用）

**验收**：门禁通过；`git grep` 三个文件名无结果。

### 1.2 移除未使用的依赖
- `apps/gateway`：`@agentclientprotocol/codex-acp`、devDependency `fontkit`
- `packages/agent-runtime`：`zod`
- `packages/protocol`：`@lexdistill/shared`
- `packages/tool-core`：`@lexdistill/protocol`

逐个确认：源码无 import、gateway sidecar 打包脚本与 Tauri 打包配置没有按名字引用（尤其 `codex-acp` 可能作为外部可执行文件被打包，查 `apps/gateway` 的 build/sidecar 脚本和 `apps/desktop`）。如果实际有用，保留并报告。改完执行 `bun install` 更新 `bun.lock`。

**不在本任务内**：`apps/web` 里的 `@assistant-ui/react` 和 `@yitom/chat-session`，见“待用户决定”。

### 1.3 收掉无人使用的导出
只处理以下明确项，不要批量处理 knip 列出的约 280 条：
- `apps/web/src/queries/useLearnerQueries.ts` 里已无消费者的重导出（knip 列出 18 个，如 `useDailyTaskQuery`、`useImportPdfMutation`、`useSubmitBatchMutation` 等）。从转发层删掉；如果子模块里的实现也没有任何消费者，一并删除实现。
- `apps/gateway/src/modules/question-generation/public.ts` 里无消费者的导出。注意 `__tests__/module-boundaries.test.ts` 和 `domain-public-ports.test.ts` 会检查 public 入口，改之前先读这两个测试，确认它们的规则。
- 只在本文件内部用到的常量和 Zod schema（如 `*InputSchema`），去掉 `export` 即可。该项可选，仅在同一文件已经被修改时顺手做。

**验收**：门禁通过；对上述文件重跑 knip，相关条目消失。

---

## 阶段 2：收掉 `useLearnerQueries` 转发层（中风险，已授权）

背景：`apps/web/src/queries/useLearnerQueries.ts` 是 P1-2 拆分后留下的重导出层，目前 72 个文件从它 import。它让“hook 归属哪个模块”这件事更难看清，也是死导出的主要来源。

步骤：
1. 对每个从 `useLearnerQueries` import 的文件，把 import 改为直接指向真实子模块（`query-keys.ts`、`profile-plan-analysis.ts`、`cards-mistakes-questions.ts`、`textbooks-annotations.ts`、`practice-collect.ts`、`practice-plan.ts`、`dictionary-curriculum-reading.ts`、`enrich-jobs.ts`、`flashcards-drafts.ts` 等）。
2. 全部迁完后删除 `useLearnerQueries.ts`。
3. 测试里的 `mock.module('.../useLearnerQueries')` 之类的模拟必须同步改到新路径，否则测试会悄悄失去模拟。改完用 `git grep useLearnerQueries` 确认结果为零。

**验收**：门禁通过；`git grep useLearnerQueries` 为空；纯 import 路径变更，无逻辑 diff。

---

## 阶段 3：数据库结构收敛为单一事实源

现状：表结构同时存在于三处，靠人工保持一致：
- `packages/storage-sqlite/src/ddl.ts`：`initSchema` 手写 46 条 `CREATE TABLE IF NOT EXISTS`，**已经是最终形态**
- `packages/storage-sqlite/src/migrations/`：v002–v048，由 `runMigrations` 在 `initSchema` 之后执行
- `packages/storage-sqlite/src/schema.ts`：Drizzle 表定义 45 张（供类型和查询用）

直接证据：`runMigrations`（`ddl.ts` 约 755 行起）在遇到 `duplicate column name` / `already exists` 时会逐条重跑并吞掉错误。原因是新库先由 DDL 建成最终结构，迁移再加列就会冲突。这让真实的迁移错误也可能被吞掉，违反 AGENTS.md 第 6 条“数据正确优先”。

### 3.1 先补一致性测试（已授权，只加测试，不改结构）
在 `packages/storage-sqlite/src/__tests__/` 新增 schema 一致性测试：
1. **新库**：内存库执行 `initSchema`，读出每张表的 `PRAGMA table_info` 和 `index_list`。
2. **老库升级**：内存库只建 v1 legacy 基线结构，再跑全部迁移，读出同样的信息。如果无法从代码还原 v1 基线，用 `output/snapshots` 里最老的快照（只读复制到临时目录），找不到就报告，不要编造基线。
3. 断言：新库与老库升级后的列名、类型、NOT NULL、默认值、索引一致；`schema.ts` 中每张 Drizzle 表的列集合与新库一致。
4. 测试跑出的现有差异**不要修**，记录在 PR 描述里，作为 3.2 的输入。可以用 `test.todo` 或已知差异白名单让门禁保持通过，白名单必须附注释说明每条差异。

### 3.2 选定单一事实源并重构迁移执行器 **【需批准】**
根据 3.1 的差异报告，给用户写一份方案，至少包含：
- 选哪一份作为事实源。推荐：**迁移文件是唯一事实源**，`ddl.ts` 的建表语句冻结为 v1 基线（或由 v2+ 迁移覆盖），`schema.ts` 由一致性测试守护；
- 如何处理已安装用户的真实库，必须遵循 `docs/database-architecture.md` 里的 rollout 顺序和 `docs/db-backup-recovery.md` 的备份流程；
- 删除 `runMigrations` 中吞错重跑分支的条件与时机；
- 回滚方式。

批准前不改 `ddl.ts`、迁移文件和 `runMigrations`。

---

## 阶段 4：拆分过大的文件（已授权，纯搬迁）

规范依据：AGENTS.md 6.5（`.tsx` 原则上 ≤300 行，绝对禁止 500+）。每个文件一个 commit，只搬迁不改逻辑。

优先级从高到低：
1. `apps/web/src/App.tsx`（545 行，唯一违反硬红线的文件）：路由/视图切换、全局 provider 组装、副作用 hook 分别拆出。目标 ≤300 行。
2. `apps/web/src/queries/textbooks-annotations.ts`（1261 行）和 `dictionary-curriculum-reading.ts`（1237 行）：按业务子域拆成多个 query 文件，与阶段 2 的直连 import 保持一致。阶段 2 完成后再做。
3. `apps/web/src/lib/toc-confirm-flow.ts`（859 行）：纯函数部分与流程状态分离。
4. 300–420 行的组件：`UserProfileModal.tsx`、`TocResultDialog.tsx`、`AgentSessionDrawer.tsx`、`AgentChatPanel.tsx`、`TextbookPipelineProgress.tsx`、`AppHeader.tsx`。按 6.5 拆分：子组件加自定义 Hook。拆分不得新增颜色字面量或数字动画时长（6.4）。

**验收**：门禁通过；目标文件行数达标；diff 中除 import/export 和文件移动外无逻辑变化。

---

## 待用户决定（agent 不要自行处理）

1. **`@assistant-ui/react`、`@yitom/chat-session`**：已在 `apps/web` 声明但源码零引用。全局 UI 规范要求聊天界面优先使用 assistant-ui，而当前聊天界面是自研的。二选一：删除依赖，或单独立项把聊天界面迁移到 assistant-ui。参考 `docs/chat-ui-integration.md`。
2. **运维/诊断脚本是否保留**：knip 标记未被引用，但可能是手动运行的工具。
   - `apps/gateway/src/scripts/`：`db-doctor.ts`、`repair-plan.ts`、`repair-apply.ts`、`snapshot-db.ts`
   - `apps/gateway/scripts/`：`scan-web-vendor-sdk.mjs`、`shell-acceptance.mjs`
   - `scripts/ops/`：kana 音频系列 5 个脚本
   - 建议：仍在用的，在对应 `package.json` 里加 script 入口，并在 `docs/engineering-runbook.md` 记录；不用的删掉。
3. **测试 fixture 生成器**：`apps/gateway/src/modules/library/__tests__/fixtures/gen/*`、`vocab-grammar-forensic-*.ts`。确认是否还需要重新生成 fixture。
4. **`DrizzleLearnerRepository` 门面**（1818 行，纯一行委托，同时实现 6 个 repository 接口）：实现已经按域分开，门面本身是主要的合并冲突点，每加一个方法要改三处。是否让调用方改为依赖按域拆分的 repository 对象？这是接口层面的架构调整，单独评估，本计划不包含。
5. **种子数据外置**：`content-template-seed.ts`（2107 行）、`kana-seed.ts`（579 行）是否改成数据文件（JSON），由打包产物携带。会影响 sidecar 打包，需要确认交付方式。

## 执行顺序与并行性

- 阶段 1 → 阶段 2 → 阶段 4 的第 2 项，必须按这个顺序执行，因为它们改的是同一批 query 文件。
- 阶段 3.1 与阶段 1/2 互不相关，可以并行交给另一个 agent。
- 所有工作都直接在当前分支 `master` 上完成，不新建分支，不推送。多个 agent 共用同一个工作区，因此：
  - 只用 `git add <具体路径>` 暂存自己改的文件，禁止 `git add -A` / `git add .` / `git commit -a`；
  - 不 `git stash`、`git reset`、`git checkout --`，也不撤销别人的改动；
  - 门禁失败时，如果原因是别人正在改的文件，等待对方或如实报告，不去修别人的文件。

## 完成报告要求

每个任务结束时报告：改了哪些文件；门禁结果（贴命令输出摘要）；哪些 knip 条目被消除；哪些条目经核实**仍在使用**而保留；任何未验证或受限的事项。
