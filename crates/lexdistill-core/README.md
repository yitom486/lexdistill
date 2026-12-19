# LexDistill 学习核心

`lexdistill-core` 是普通 Rust 库。宿主提供当前时刻、卡片和评分，调用方负责鉴权、加载卡片、检查评分是否过期，并在一次事务内写入结果和排程记录。核心不访问时钟、数据库或网络。Tauri 命令、Flutter 绑定和其他界面的类型留在宿主。

## 复习调度

```rust
use lexdistill_core::fsrs::{self, Card, Rating, State};

let now = 1_767_225_600_000;
let trace = fsrs::schedule(fsrs::ID, fsrs::VERSION, Card::new(now), Rating::Good, now).unwrap();
assert_eq!(trace.output_state.state, State::Learning);
assert_eq!(trace.output_state.due_at_ms, now + 600_000);
```

- 新评分使用当前版本。历史重放必须传入原记录的算法 ID、版本和评分时刻。版本不匹配时返回 `E_ALGORITHM_VERSION`。
- 时间单位为 Unix 毫秒，经过天数按 UTC 日界计算。现有卡片协议使用 ISO 字符串，接入时在边界转换。Rust 的 `Card` 只表示排程状态。不要把它直接写进现有数据库。
- `Trace` 同时携带输入快照与输出状态。下一步沿用 `trace.output_state`。无效时间、记忆参数或计数溢出返回 `E_INVALID_INPUT`。未知评分在反序列化时拒绝。
- 保留 [现有 TS 调度器](../../packages/learning-algorithms/src/fsrs.ts) 的 6.0.1 行为。使用双精度、21 个默认权重、0.9 目标记忆率、短期学习和确定性间隔。公式与短期步骤移植自 [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs)，随库保留 [MIT 声明](LICENSE-ts-fsrs)。`fsrs 7.0.0` 的公开记忆状态是单精度，`rs-fsrs 1.2.1` 采用 19 个权重。这里优先保持已存卡片的排期。

## 验证

从仓库根目录运行。纯 Rust 测试不需要 Bun、图形环境或本地服务。

```sh
cargo test --locked -p lexdistill-core
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
```

跨语言测试额外需要锁定的 TypeScript 依赖。每个时区都由现有 TS 引擎生成合成样本。Rust 从上一轮自己的结果继续计算，逐步核对所有状态字段，出现差异时输出时区、序号与输入。测试不会读取学习库。

```sh
bun install --frozen-lockfile
cargo test --locked -p lexdistill-core --test parity -- --ignored --nocapture
```
