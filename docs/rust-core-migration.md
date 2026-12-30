# LexDistill 共享 Rust 核心迁移计划

2026-12-18 · 以 [v0.3.2](https://github.com/yitom486/lexdistill/releases/tag/v0.3.2) 的 `39c1748` 为基线。本文保留当时的评审方案和复现实验，代码链接指向 v0.3.2。当前实现和验收状态见[交接台账](desktop-learning-plan.md#交接台账)。

## 先验证一个复习用例

目标是让桌面和手机在同一份学习记录上算出相同的下一次复习时间，并逐步减少桌面端随包分发的运行时。先保留 React 和 Tauri。把确定性调度写成普通 Rust 库，时间由调用者提供，核心不依赖 Tauri、WebView、HTTP、数据库或指定模型。第一步只引入一个库，存储和平台接入等有实际需求再拆。

目前[页面 API](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/web/src/lib/api-client.ts)依赖 Hono 类型，[实时通道](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/web/src/lib/gateway-client.ts)依赖网关。桌面[宿主](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/desktop/src-tauri/src/lib.rs)启动本地进程。[复习用例](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/gateway/src/modules/review/public.ts)由 HTTP 和 MCP 共用，负责身份、重复提交和事务交接。独立分支 `feature/tauri-mobile` 的 `67a0fc9` 已有本地 SQLite 和 Tauri 命令，调度还在 TS。它可用于验证复用，尚未并入本版本。

| 路线 | 好处 | 成本与选择 |
| --- | --- | --- |
| 先将整套 Gateway 改写成 Rust HTTP 服务 | 短期可以沿用多数 URL 和 WS 协议 | 仍要替换 Hono 类型，重做所有路由、流式事件和进程管理，首次可验收范围过大 |
| 逐个用例迁入进程内 Rust 库 | 能独立回放，手机可先离线使用，同一库可供不同 UI 调用 | **建议采用**。共存期间明确每类写入的唯一所有者，旧入口完成切换后即清理 |

桌面新入口用 Tauri 命令调用用例，事件用于进度与取消结果。旧业务继续走现有 HTTP/WS。仅在远程访问有明确需求时增加独立服务适配器。GPUI 可直接调用 Rust 库，Flutter 可通过窄接口绑定同一组用例。更换 UI 仍需重做视图、交互、输入法与无障碍适配。现在不引入第二套 UI、同步协议或额外常驻服务。

## 分阶段迁移与停止条件

| 阶段 | 范围 | 通过条件 |
| --- | --- | --- |
| RC1 调度对照 | 固定[现有算法](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/packages/learning-algorithms/src/fsrs.ts)的输入、输出和错误。先评估成熟 Rust 实现，核对公式、参数、短期学习步长和取整方式 | 下方回放逐步通过。仅用合成数据，差异可定位到具体输入。失败时保留 TS 路径 |
| RC2 两端试用 | 手机分支在 `rate_card` 内从本机记录计算排期。桌面在只读测试中回放同一批输入，原有入口仍独占写入 | 两端运行同一库。手机离线评分、重启、重复点击均正确。Android、iOS 分别记录真机结果，未测平台单列 |
| RC3 桌面复习写入 | 先实现并验证一致性备份。Rust 用例接管复习，页面、HTTP 和 MCP 同时切换到同一写入入口。暂留的 Gateway 只转发该用例 | 核对用户归属、预期到期时间、并发过期请求和失败重试。[卡片、排程事件与每日计数](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/gateway/src/modules/review/persistence/review-outcome.ts)同事务提交，失败无部分写入。恢复旧版数据演练通过后才切换 |
| RC4 其余本地业务 | 按数据归属迁移题库与学情、教材导入、PDF 和语音。逐项清点依赖 Node 的绑定、动态库和资源，优先复用正式发布的 Rust 接口 | 每项分别核对输入输出、重复导入、断点恢复、取消和资源释放。旧接口无调用方后清理。文档、音频和大块二进制不随每条 UI 事件重复传送 |
| RC5 Agent 与进程收尾 | 保留 ACP Client 的能力边界。逐项验证 MCP 命名空间、工具权限与审批、主聊和专题隔离、流式恢复、中断与进程回收 | 核对[打包脚本](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/gateway/scripts/build-sidecar.ts)、[启动分支](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/gateway/src/sidecar.ts)及[备份调用](https://github.com/yitom486/lexdistill/blob/39c17486ed4515cd857acca3493e6dad8f15cd50/apps/desktop/src-tauri/src/backup.rs)。HTTP/WS、`--backup-database`、`--acp-engine` 均有经验证的替代后再移除原 Gateway |
| RC6 安装包验收 | 对各平台分别构建、升级、回滚并复测体积。再决定是否值得改造 ACP 的分发方式或单独试验 GPUI | 无开发环境的机器可安装、复习、导入、启动导师和恢复备份。记录新增运行前提、下载量、解包体积、冷启动与空闲内存，更新验签通过 |

所有阶段均保留单一写入者。切换前在临时库做故障注入和跨入口并发测试。数据库结构变化前停止写入，使用 SQLite 一致性快照并验证恢复，避免遗漏 WAL 中的提交。切换后有新增学习记录时，先验证向后兼容或完成反向迁移，不用旧快照覆盖新记录。导师辅助练习、假名自适应与正式卡片评分的记分规则分别验证。

## RC1 回放基线

建议的纯函数输入为 `(算法版本, 卡片状态, 评分, 复习时间戳毫秒)`，返回新状态与可重放的调度记录，或稳定的业务错误码。固定 FSRS `6.0.1`、目标记忆率 0.9、关闭 fuzz、启用短期学习。先保持当前行为，不在迁移过程中调整参数。

在仓库根目录使用锁定依赖与 Bun 1.4.4 运行以下只读样本。以美国夏令时切换附近的绝对时刻为起点，遍历 4 种评分、深度 5，每个时区产生 1,364 个结果。v0.3.2 的三个 TS 输出摘要均为 `bc4997cec627c0fe7a2876ef6eac24f885fabf29272b706a1589b9e60a3c67e9`。

```sh
set -e
for z in UTC Asia/Shanghai America/Los_Angeles; do
TZ="$z" bun -e '
import {initFsrsState,scheduleNextReview} from "./packages/learning-algorithms/src/fsrs.ts";
const base=Date.parse("2026-03-08T09:55:00Z");
const out=[]; const ratings=["AGAIN","HARD","GOOD","EASY"];
function walk(s,i){
  if(i===5)return;
  const now=new Date(base+[0,600000,86400000,604800000,2592000000][i]);
  for (const r of ratings){
    const next=scheduleNextReview(s,r,now);
    out.push(next);
    walk(next,i+1);
  }
}
walk(initFsrsState(new Date(base)),0);
console.log(process.env.TZ,out.length,Array.from(new Set(out.map(x=>x.state))),new Bun.CryptoHasher("sha256").update(JSON.stringify(out)).digest("hex"))'
done
```

摘要仅用于复现 TS 基线。跨语言对比按字段做，避免 JSON 字段顺序干扰。状态、时间戳、步数、间隔、复习及遗忘次数、错误码逐条相等。稳定性和难度逐项记录绝对与相对误差，有偏差时必须解释并验证长期序列不改变排期。另补长间隔、过期卡、缺失可选字段、系统时间回退、非法评分与版本不符。当前尚未做 Rust 对照。

## 体积基线与判断标准

[Linux amd64 DEB](https://github.com/yitom486/lexdistill/releases/download/v0.3.2/LexDistill_0.3.2_amd64.deb) 的 SHA-256 为 `fdb82f269705e83b1d8620290b5ff8778023deb116e6d624df5ad3bf13e77ce1`。使用 `dpkg-deb --extract`，累加 `usr/` 下文件字节，按 1 MiB = 1,048,576 字节折算。解包数据不含系统依赖、运行缓存或学习资料。

| 项目 | MiB | 说明 |
| --- | ---: | --- |
| DEB 下载 | 80.02 | 已压缩 |
| 解包文件合计 | 168.13 | 以下三项包含在内 |
| `lexdistill-gateway` | 123.32 | 占解包总量 73.35%，含 Bun 和打包的业务依赖 |
| `lexdistill-desktop` | 25.61 | 桌面宿主及嵌入资源 |
| PDF 运行库目录 | 18.98 | 含 PDFium 和原生绑定 |

在 Linux x64 上用 Bun 1.4.4 的 `bun build --minify --compile` 分别编译只打印一行的入口和从 `apps/gateway` 解析出的 `@yitom/acp-client/sidecar`（0.4.11），得到 **104.07 MiB** 和 **104.51 MiB**。这是体积对照，未验证独立入口具备完整产品功能。

- 只保留相同方式编译的 ACP 进程，和当前 Gateway 的文件差值为 **18.80 MiB**。两文件各自 gzip 6 级压缩后的差值约 **4.43 MiB**。这些差值尚未扣除新增 Rust 实现，也不能直接换算成安装包节省量。
- 假设完整移除 Gateway，现有其余文件合计 **44.81 MiB**。还要加上替代实现、必要的 Agent、PDF、音频与平台依赖。只有后续能去掉随包分发的 Bun 运行时，才有机会省掉这部分固定成本。
- 对每个操作系统、架构、安装格式分别保留同功能的前后两包。另计首次启动下载和必装依赖。不要把 Linux 数字套到 DMG，也不要将用户另装 Bun 或 Node 计为瘦身收益。每阶段分别报告体积变化和功能验证结果。
