# modules/learning-progress — 学习进度领域

画像、技能指标、每日计划/活动、错题生命周期、学习分析编排、练习成绩回写。
今日计划读取自定义练习计划的运行进度，另行保存本地短练习的题目、状态和反馈。

| 路径 | 内容 |
|---|---|
| `domain/` | 短练习选题、作答判定、暂停和时长调整 |
| `persistence/` | daily-warmup、profile、profile-internals、mistakes、activity-plan、learning-records（假名/阅读成绩回写） |
| `application/` | learning-analysis（分析快照） |
| `tools/` | learning-progress |
| `http/` | 画像/任务/计划/错题/分析路由 |
| `websocket/` | 画像读取/更新、每日进度读取/活动记录的 WS 协议适配；通过 `public.ts` 暴露给 Gateway Runtime |
