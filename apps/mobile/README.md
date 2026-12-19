# LexDistill 手机端

当前为 Android ARM64 离线复习预览。包名为 `com.lexdistill.mobile`。首次打开时从共享入门卡创建日语和英语各两张卡，可以继续手动添加。翻面后选择难度即可记录复习，下方的时间是预计间隔。

手机数据独立于桌面。当前没有配对、云同步、AI 会话、教材导入或录音。没有导出功能，卸载或清除应用数据会丢失本机记录。请用测试内容试用。

## 本地构建

在仓库根目录运行。需要 Bun 1.4.4、Rust、JDK 17、Android SDK、NDK、Android 平台及构建工具。使用 Android Studio 或 Android CLI 配置 `JAVA_HOME`、`ANDROID_HOME` 与 `NDK_HOME`。首轮验证使用 Android 36 和 37.0 平台、Build Tools 37.0.0 以及 NDK 28.2.13676358。

```sh
bun install --frozen-lockfile
rustup target add aarch64-linux-android
cd apps/mobile
bun run android:init
bun run android:apk
```

首次初始化时根据已锁定的 Tauri CLI 生成 Gradle 工程，并复制仓库内的 Android 图标。生成目录不提交，持久改动应放在生成流程、Rust 或原生插件中。`android:apk` 生成调试包，`android:release` 生成未签名的优化 APK。输出位于 `src-tauri/gen/android/app/build/outputs/apk/universal/`。测试签名仅供内部验证。

iOS 共用前端与 Rust 入口。需在安装 Xcode 的 macOS 上准备 Apple 编译目标、签名和设备。先执行 `bun run --filter @lexdistill/web build:mobile`，再在本目录执行 `bun run ios:init` 和 `bun run ios:dev`。这些步骤尚未验证。

## 存储和复习

- `apps/web/src/mobile` 使用已有界面组件、TanStack Query 及本机 Tauri 命令。SQLite 操作不依赖网络在线状态。Vite 单独生成 `apps/mobile/dist`，不加载桌面 Gateway。
- 原生入口提供读取、加卡、预估间隔与评分。应用数据目录的 `review.sqlite` 保存卡片和不可修改的评分事件。卡片编号与复习次数共同标识一次评分，完全一致的重试可安全重放，冲突和跳号会被拒绝。
- [Rust 存储库](../../crates/lexdistill-storage/src/mobile.rs)按原始评分时间重放旧版 v1 事件。v1 没有算法字段，固定使用 FSRS 6.0.1。更换排程算法需显式迁移，避免旧记录被新默认参数重新解释。
- 翻面时才计算四档间隔。评分事务从库内重建当前卡片，检查到期时间和序号后提交。界面仅在拿到匹配的卡片回执后更新，无需传回历史事件。损坏或孤立的记录会阻止加载，不自动重置。

## 验证

```sh
# 在仓库根目录运行
bun test apps/web/src/mobile
cargo test --locked -p lexdistill-storage
cargo test --locked -p lexdistill-storage --test mobile_contract -- --ignored
bun run typecheck
bun run --filter @lexdistill/web build:mobile
cargo check --locked --manifest-path apps/mobile/src-tauri/Cargo.toml
```

真机验收时先关闭网络，冷启动后新建卡片、翻面并评分。结束应用后重新打开，确认记录、到期顺序和待学数量。再检查键盘遮挡、系统返回、前后台切换和到期提醒文字。记录实际机型与 WebView 版本。
