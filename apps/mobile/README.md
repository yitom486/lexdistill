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
- 原生入口只提供读取、加卡、评分。应用数据目录的 `review.sqlite` 保存卡片和不可修改的评分事件。卡片编号与复习次数共同标识一次评分，完全一致的重试可安全重放，冲突和跳号会被拒绝。
- 首次读取或错误恢复时按原始评分时间调用共享 FSRS-6 重建排程。正常评分只在写入确认后更新当前卡片。更换排程算法前需验证历史重放的一致性。

## 验证

```sh
# 在仓库根目录运行
bun test apps/web/src/mobile
cargo test --locked --manifest-path apps/mobile/src-tauri/Cargo.toml --lib
bun run typecheck
bun run --filter @lexdistill/web build:mobile
```

真机验收时先关闭网络，冷启动后新建卡片、翻面并评分。结束应用后重新打开，确认记录、到期顺序和待学数量。再检查键盘遮挡、系统返回、前后台切换和到期提醒文字。记录实际机型与 WebView 版本。
