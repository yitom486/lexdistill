# Gateway 基础设施

| 路径 | 职责 |
|---|---|
| [drizzle-learner-repository.ts](drizzle-learner-repository.ts) | 打开共享连接，组合领域仓储，提供事务、沙盒和备份 |
| [repositories/](repositories/) | 按复习、词典、教材、练习等领域绑定查询和命令 |
| [persistence/repo-context.ts](persistence/repo-context.ts) | 定义跨领域读取、写入和事务回调可用的最小接口 |
| [persistence/savepoints.ts](persistence/savepoints.ts) | 在同一 SQLite 连接上处理异步事务 |
| [persistence/app-paths.ts](persistence/app-paths.ts) | 解析应用数据路径 |

新增操作在对应领域维护，在该领域仓储中绑定。路由通过 `GatewayDeps<Repository>` 或 `RouteDeps` 声明依赖。共享的 `persistence/` 不引用领域模块。生产代码只在连接定义和启动装配中直接使用 `getRawDb()`。
