# LexDistill GPUI 独立预览

Linux x86_64 和 Windows x64 可以并行安装预览版与原客户端。预览版有自己的程序、档案和版本号。**两边的学习进度不会同步。** 请保留原客户端和学习备份，只用预览版做可舍弃的练习。长期 AI 对话、凭据和旧版界面偏好留在原客户端。

**从 preview.1 升级**　首版的 Linux 下载文件名被 GitHub 改写，导致首版客户端漏掉预览更新。请从下方链接手动下载 preview.2 或更高版本，按本页说明验签、关闭旧预览再安装。无需删除学习档案。

## 下载与验签

在 [GitHub 预览发布列表](https://github.com/yitom486/lexdistill/releases?q=gpui-v)选择标有 Pre-release 的目标版本。检查标签以 `gpui-v` 开头。Linux 下载 `lexdistill-native-preview_*_amd64.deb`，Windows 下载 `LexDistill-GPUI-*-x64-setup.exe`。如果没有匹配的公开发行包，请等待新版本。

先核对来源，再打开安装包。签名使用 [GitHub 构建证明](https://github.com/actions/attest)。`SHA256SUMS` 供额外检查文件完整性。Windows 预览包没有 Authenticode 签名，系统可能显示未知发布者。如果设备策略要求签名发布者，请保留原客户端。

使用支持 [gh attestation verify](https://cli.github.com/manual/gh_attestation_verify) 的 GitHub CLI 并登录。下列示例从可信的项目源码根目录运行，需要 Python 3.10 或以上。把版本与文件路径换成实际下载值。验证工具会核对公开预览、标签指向的提交、仓库、签名工作流、主线分支和托管构建来源。任一检查失败都应停止安装。

Linux 终端示例

```bash
python3 -B scripts/gpui_preview.py verify --tag gpui-v0.1.0-preview.2 --file ~/Downloads/lexdistill-native-preview_0.1.0-preview.2_amd64.deb
```

Windows PowerShell 示例

```powershell
py -3 -B scripts/gpui_preview.py verify --tag gpui-v0.1.0-preview.2 --file "$HOME\Downloads\LexDistill-GPUI-0.1.0-preview.2-x64-setup.exe"
```

没有源码时，可以直接用 GitHub CLI 验证。下例中的 `FILE` 是本地安装包路径，`SHA` 是发行说明中的 40 位提交号。Windows 上也可直接把这两个参数换成实际值。

```bash
gh attestation verify FILE --repo yitom486/lexdistill --signer-workflow yitom486/lexdistill/.github/workflows/gpui-preview.yml --source-ref refs/heads/master --source-digest SHA --deny-self-hosted-runners
```

## 安装与第一次启动

- Linux 使用 Ubuntu 22.04 或更高版本的图形桌面，在下载目录执行 `sudo apt install ./lexdistill-native-preview_0.1.0-preview.2_amd64.deb`。如有黑屏，记录显卡和驱动信息，然后尝试菜单中的“使用软件 OpenGL 打开”。
- Windows x64 运行通过验证的安装程序，在开始菜单找 `LexDistill GPUI Preview`。安装路径为当前用户的 `%LOCALAPPDATA%\Programs\LexDistill GPUI Preview`。

第一次直接启动会建立独立新档案。如果要带入原有学习记录，请先结束原客户端中的学习与会话并完全退出，在**首次打开预览版前**按以下顺序运行。检查失败时停止，保留现有目录。已存在的预览档案不会被覆盖。

```bash
lexdistill-native --check-desktop && lexdistill-native --prepare-desktop && lexdistill-native
```

```powershell
$client = "$env:LOCALAPPDATA\Programs\LexDistill GPUI Preview\lexdistill-native.exe"
foreach ($step in @('--check-desktop', '--prepare-desktop')) {
    $process = Start-Process -FilePath $client -ArgumentList $step -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "档案准备失败，请保留原始数据。" }
}
Start-Process -FilePath $client
```

## 更新和切回

1. 从学习设置点击“检查预览更新”。客户端只在点击时请求 GitHub 公开发布列表，不发送学习记录或模型凭据。它检查最近 30 个发行条目，展示版本号更高且双平台安装包和摘要齐全的预览版。未找到、请求失败和没有更高版本会分别提示。
2. 打开目标版本的下载页。按照上面的步骤验签，关闭预览客户端，备份试用档案，再安装新版。预览版不接管正式版的 `latest.json`，不会在后台静默安装。升级时不要重复准备旧版副本。
3. 切回时关闭预览客户端，重新打开原 LexDistill。确认原有学习进度、语种和长期对话保持不变。预览中新增的记录仍在 `com.lexdistill.native`。请勿把预览数据库直接覆盖回正式档案。
4. 如需卸载，在 Windows 的已安装应用中选择 `LexDistill GPUI Preview`，Linux 运行 `sudo apt remove lexdistill-native-preview`。卸载保留用户数据。如果需要降级预览客户端，请先恢复对应版本的预览档案备份，避免让旧程序写入较新格式。

## 维护与发布

- 版本由 `apps/native/Cargo.toml` 中的 `X.Y.Z-preview.N` 和对应锁文件维护，序号从 1 开始。Linux 安装包内部用 `~preview.N` 保持 DEB 排序。下载文件名只使用连字符、点和下划线，避免 GitHub 重命名。推送 `rc/gpui-*` 分支会启动独立打包演练和项目 CI。演练只保留 14 天的 Actions 测试产物。
- 更改后运行 `python3 -B scripts/test_gpui_preview.py`。在 [GPUI Preview 工作流](https://github.com/yitom486/lexdistill/actions/workflows/gpui-preview.yml) 选择 `master`，留空 `publish_tag` 仅验证。公开发布时等待同一提交的主线 CI 成功，然后填写与清单匹配的新标签，如 `gpui-v0.1.0-preview.2`。不要手工预建标签。
- 工作流在两个干净环境编译、安装、检查版本和 PDF 进程、重装并卸载，核对两个档案目录中的标记。Linux 额外检查动态库基线与软件 OpenGL 首屏。Windows 仍需物理设备验证窗口、缩放与真实输入。门禁运行不使用真实模型账号或个人学习库。
- 发布任务依次核对双平台产物、生成并验证构建证明、生成 SHA-256 清单，再检查主线和标签。先上传草稿，从 GitHub 回读三个资产的名称、长度和 SHA-256。全部一致才转为公开 Pre-release，禁用 Latest。已有标签时拒绝覆盖。发布后核对正式版 Latest 未移动和两个公开安装包的签名。
