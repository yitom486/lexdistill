# LexDistill AI 运维观测

当前开发版已移除旧 Gateway。Rust Agent 保留调用追踪回执，桌面端的 OTLP 上报尚未接回。运行 `bash ops/ai-observability/check.sh` 可校验告警规则、启动隔离的观测栈并检查 Grafana 健康状态。此命令不验证应用指标传输。

<details>
<summary>旧 Gateway 构建的配置和指标说明（历史记录）</summary>

桌面端默认将 AI 调用明细保存在本机，查一轮对话只需要 Gateway。需要看趋势和告警时，可以在同一台机器启动 OpenTelemetry Collector、Prometheus 和 Grafana，再显式开启汇总指标。以下命令从仓库根目录运行，要求 Gateway 与原生宿主包含本次改动。

## 先查本机

Linux 默认路径如下。若使用了 `LEXDISTILL_TELEMETRY_DB`，请以启动桌面时的绝对路径为准。其他平台在应用数据目录查找 `lexdistill-telemetry.db`。

```bash
db="${LEXDISTILL_TELEMETRY_DB:-${XDG_DATA_HOME:-$HOME/.local/share}/com.lexdistill.desktop/lexdistill-telemetry.db}"
bun run ai:diagnostics --db "$db" --hours 24

# 安装后的 Gateway 也能独立执行，无需 Bun
lexdistill-gateway --ai-diagnostics --db "$db" --hours 24
```

从结果的 `recentFailures` 或 `slowestPrompts` 复制一个 32 位小写十六进制 `traceId`，再运行以下命令。只读模式不启动服务，不建库，不读取学习内容。缺失或无法读取的库返回 1，参数错误返回 2，找不到该 AI 追踪返回 3。

```bash
bun run ai:diagnostics --db "$db" --trace "$traceId"
```

- `--hours` 默认 24，允许 1 到 720，与 `--trace` 互斥。按结束时间汇总最近最多 20,000 条记录，`truncated` 表示查询截断。独立遥测库默认每 200 次写入检查滚动上限，普通调用与 AI 共用 20,000 条 Span 的容量。已清理或写入时遇锁的记录无法补查。
- `operations` 按操作分别列出结果、错误类型和毫秒耗时。P50、P95 采用排序后的最近秩。`firstTextMs` 覆盖收到正文的请求，包含随后取消的请求。看板的首段正文只统计完成的请求，使用直方图估算。
- `tokens.reportedTurns` 是明确报告单轮输入和输出用量的请求数。没有此类样本时总量为 `null`，明确报告零时保留零。上下文占用、会话累计值、推理片段和模型价格都不用于推算。
- 通过 `parentSpanId` 还原一次调用。主聊或题目导师从 `ws.turn` 开始，`agent.prompt` 包含等待正文、模型处理、工具和审批。其子项 `turnforge.prompt` 表示 Rust 端执行，`agent.approval` 表示等待权限决策。MCP 工具可以直接挂在回合下。各阶段时间会重叠，错误也可向上层传播。统计失败对话时只看 `ws.turn`。
- 独立任务也可能产生 `agent.prompt`。未经过原生 TurnForge 的执行路径没有对应的 Rust 明细。缺少或无法校验原生回执会计入 `missingNativeReceipts`，保留 Gateway 的执行结果。

## 启用本机看板

需要 Docker Compose v2。服务端口只绑定回环地址。Grafana 为本机匿名只读访问，Prometheus 和 Collector 也仅适用于可信本机。不要把这些端口转发到公网。

```bash
docker compose -f ops/ai-observability/compose.yaml up -d

# 先退出旧进程，再从同一终端启动本次构建的桌面端
LEXDISTILL_AI_METRICS=1 \
OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=http://127.0.0.1:14318/v1/metrics \
lexdistill-desktop
```

开发时可将最后一行换为 `bun run dev:desktop`。在桌面端正常发起一次 AI 请求，等待约 60 秒上报和下一次 10 秒抓取，打开 [Grafana 看板](http://127.0.0.1:13000/d/lexdistill-ai)。端口冲突时，可分别设置 Compose 的 `LEXDISTILL_OTLP_PORT`、`LEXDISTILL_PROMETHEUS_PORT`、`LEXDISTILL_GRAFANA_PORT` 并同步调整请求地址。

## 看板与告警

| 要排查的问题 | 先看什么 | 如何判断 |
| --- | --- | --- |
| 采集在线但没有数据 | [抓取目标](http://127.0.0.1:19090/targets)、观测覆盖 | 在线仅表示 Prometheus 能访问 Collector。检查桌面进程的开关和完整指标地址、最近是否确实发生 AI 请求、Gateway 配置警告。 |
| 对话失败 | 对话失败率、失败与超时分类 | 分子为失败与超时，分母排除用户主动中断。只有中断时不显示百分比。按本机失败时间查追踪。 |
| 用户等得久 | 首段正文 P95、各阶段耗时 P95 | 先区分会话建立、等待审批、MCP 工具和执行耗时。首段正文不包含空片段和推理文本，不能当成供应商的首 Token 指标。 |
| 用量偏低 | 观测覆盖、已报告的 Token 总量 | 比较请求数、有用量的请求数和缺失回执数。只累计明确报告的单轮用量，无法作为计费凭据。 |

看板显示当前采集周期的累计值和分布。选择时间范围可以查看历史变化。Collector 重启或某个序列连续 30 分钟没有新样本时，该序列会重新计数。Prometheus 保存抓取历史，默认保留 7 天、容量目标 256 MB。

[本机告警](http://127.0.0.1:19090/alerts) 每 30 秒评估一次。以下为可在 [alerts.yaml](alerts.yaml) 调整的起始阈值，未配置外部通知。

- `LexDistillCollectorDown` 在 Prometheus 连续 1 分钟抓取失败时触发。
- `LexDistillAgentFailures` 在近 10 分钟原生 Agent 请求失败和超时的估算增量达到 3 次、且条件持续 1 分钟时触发。取消、拦截和达到上限均排除。新序列首次采样前和采集停顿期间的变化可能无法计入，单次故障请查本地记录。

## 数据边界和退出

- 默认关闭 AI 指标导出。只设置通用的 `OTEL_EXPORTER_OTLP_ENDPOINT` 不会导出 AI 明细或启用 AI 指标，该变量仍控制原有通用追踪。设置 `LEXDISTILL_AGENT_TRACING=0` 并重启可同时关闭 AI 明细和 AI 指标，已有记录仍按原规则保留。
- 本机 AI 记录采用字段白名单，保留操作、父子关系、阶段时间、状态、已登记工具名及明确用量。AI 追踪不记录原始对话、推理、工具实参、错误原文、用户标识、模型配置和密钥。该库也包含普通追踪与导入事件，排障只分享核对过的诊断输出，不要上传整个数据库。
- AI 指标仅发送聚合值和限定的标签，不包含追踪 ID、工具名或用户标识。OTLP/HTTP 使用完整的指标端点。非回环地址要求 HTTPS，拒绝 URL 用户信息、查询和片段。有通用 OTLP 请求头时，通用端点与指标端点须同源。Gateway 不会把 OTLP 导出配置传给原生模型进程。
- 指标按增量上报，单并发，单次传输超时 1 秒。指标收集或上报失败可能丢样，业务不会因此重试。指标关闭等待上限 2 秒。每个指标默认最多 256 个标签组合，Collector 最多跟踪 4,096 个增量序列。
- 关闭看板时先退出开启上报的桌面进程，再运行 `docker compose -f ops/ai-observability/compose.yaml down`，保留 Prometheus 数据卷。下次启动桌面时省略两个上报变量。

## 指标对照

| OpenTelemetry 仪器名 | 单位与口径 |
| --- | --- |
| `gen_ai.client.invoke_agent.duration` | 秒。Gateway 向原生 Agent 发起一次 prompt 到其结束的时间，采用 [OpenTelemetry GenAI 的 invoke_agent 命名](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/model/gen-ai/metrics.yaml)。 |
| `lexdistill.ai.first_text.duration` | 秒。从原生请求开始到第一段非空正文。 |
| `lexdistill.ai.operation.duration` | 秒。回合、会话、审批、工具与 Rust 操作各自的耗时。 |
| `lexdistill.ai.turn.tokens` | Token。按输入和输出分别记录单轮分布。 |
| `lexdistill.ai.native_receipts.missing` | 次。预期原生回执缺失或未通过校验。 |

</details>
