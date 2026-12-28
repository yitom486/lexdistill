mod anki;
mod apkg;
mod card_formats;
mod curriculum;
mod dictionary;
mod gateway_port;
mod local_review;
#[cfg(target_os = "linux")]
mod microphone_linux;
mod practice;
mod public_http;
mod review_pipe;
mod textbook_pdf;
mod tts;
mod updates;
mod web_import;

use gateway_port::pick_gateway_port;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
mod windows_job;
#[cfg(windows)]
use windows_job::JobObject;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

/// 学习 Studio 桌面壳命令（P4-B 平台能力 Rust 侧）。
/// 与 `apps/web/src/platform/tauri-capabilities.ts` 经 `window.__TAURI__.core.invoke` 对接。
/// 命令名与 TS 侧 `tauriInvoke(cmd, ...)` 字符串严格一致。
///
/// 用系统浏览器打开外链，避免在 WebView 内跳转。
#[tauri::command]
async fn platform_open_external_url(_app: tauri::AppHandle, url: String) -> Result<(), String> {
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| format!("打开外链失败：{e}"))
}

/// 写入系统剪贴板。
#[tauri::command]
async fn platform_clipboard_write_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("写入剪贴板失败：{e}"))
}

/// 弹出保存对话框并把文本内容写入用户选择的路径。
#[tauri::command]
async fn platform_save_text_file(
    app: tauri::AppHandle,
    filename: String,
    content: String,
    _mime_type: String,
) -> Result<(), String> {
    let path = app
        .dialog()
        .file()
        .set_file_name(&filename)
        .add_filter("文件", &[get_extension(&filename)])
        .blocking_save_file()
        .ok_or_else(|| "未选择保存路径".to_string())?;

    match path {
        tauri_plugin_dialog::FilePath::Path(p) => {
            std::fs::write(p, content).map_err(|e| format!("写入文件失败：{e}"))
        }
        tauri_plugin_dialog::FilePath::Url(_) => Err("保存路径无效：非本地文件路径".to_string()),
    }
}

fn get_extension(filename: &str) -> &str {
    filename
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .unwrap_or("txt")
}

/// 弹出原生文件选择对话框，选择一个本地文件并返回其绝对物理路径。
#[tauri::command]
async fn platform_pick_file(
    app: tauri::AppHandle,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let mut builder = app.dialog().file();
    let exts: Vec<&str> = extensions.iter().map(|s| s.as_str()).collect();
    if !extensions.is_empty() {
        builder = builder.add_filter(&filter_name, &exts);
    }
    let res = builder.blocking_pick_file();
    match res {
        Some(tauri_plugin_dialog::FilePath::Path(p)) => Ok(Some(p.to_string_lossy().to_string())),
        Some(tauri_plugin_dialog::FilePath::Url(u)) => Ok(Some(u.to_string())),
        None => Ok(None),
    }
}

/// 窗口控制命令（沉浸式无边框自定义顶栏）。
#[tauri::command]
async fn platform_window_minimize(window: tauri::Window) -> Result<(), String> {
    window
        .minimize()
        .map_err(|e| format!("最小化窗口失败：{e}"))
}

#[tauri::command]
async fn platform_window_toggle_maximize(window: tauri::Window) -> Result<bool, String> {
    let is_max = window
        .is_maximized()
        .map_err(|e| format!("检查窗口最大化状态失败：{e}"))?;
    if is_max {
        window
            .unmaximize()
            .map_err(|e| format!("还原窗口失败：{e}"))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| format!("最大化窗口失败：{e}"))?;
        Ok(true)
    }
}

#[tauri::command]
async fn platform_window_is_maximized(window: tauri::Window) -> Result<bool, String> {
    window
        .is_maximized()
        .map_err(|e| format!("获取最大化状态失败：{e}"))
}

#[tauri::command]
async fn platform_window_close(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|e| format!("关闭窗口失败：{e}"))
}

// ---------------------------------------------------------------------------
// P4-B：Agent Gateway sidecar 生命周期与数据库备份
// 网关以编译产物 sidecar 随壳启动（`bun scripts/build-sidecar.ts` 产出
// `binaries/lexdistill-gateway-<target-triple>`），库路径指向系统应用数据目录，
// 重启后学习数据保留；前端在启动时读取本次进程协商出的本机端口。
// ---------------------------------------------------------------------------

/// 网关 SQLite 库路径：系统应用数据目录（重启保留、卸载清理，区别于仓库根开发库）。
fn gateway_db_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("lexdistill.db"))
        .map_err(|_| "无法定位学习库目录。".to_string())
}

/// sidecar 子进程句柄：保活至应用退出（Tauri 退出时自动回收）。
/// Windows 下同时持有 Job Object，直到 Child 完成关闭流程后再释放。
struct GatewaySidecar {
    child: std::sync::Arc<std::sync::Mutex<Option<Child>>>,
    #[cfg(windows)]
    job: std::sync::Mutex<Option<JobObject>>,
}

impl GatewaySidecar {
    // Allow the gateway to drain active turns and disconnect the SDK before forcing exit.
    const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(30);
    const FORCE_REAP_TIMEOUT: Duration = Duration::from_millis(750);
    const REAP_POLL_INTERVAL: Duration = Duration::from_millis(20);

    #[cfg(any(not(windows), test))]
    fn new(child: Child) -> Self {
        Self {
            child: std::sync::Arc::new(std::sync::Mutex::new(Some(child))),
            #[cfg(windows)]
            job: std::sync::Mutex::new(None),
        }
    }

    #[cfg(windows)]
    fn new_with_job(child: Child, job: JobObject) -> Self {
        Self {
            child: std::sync::Arc::new(std::sync::Mutex::new(Some(child))),
            job: std::sync::Mutex::new(Some(job)),
        }
    }

    /// 停止 sidecar；重复调用安全，窗口关闭和应用析构可以同时兜底。
    fn shutdown(&self) {
        let child = match self.child.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };

        let Some(mut child) = child else {
            return;
        };

        Self::shutdown_child(&mut child);
        drop(child);
        #[cfg(windows)]
        self.release_job();
    }

    fn shutdown_child(child: &mut Child) {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => {}
            Err(error) => {
                eprintln!("[sidecar] 检查网关退出状态失败：{error}");
            }
        }

        if let Some(stdin) = child.stdin.as_mut() {
            if let Err(error) = stdin.write_all(b"shutdown\n").and_then(|_| stdin.flush()) {
                eprintln!("[sidecar] 写入网关优雅关闭命令失败：{error}");
                Self::force_stop(child);
                return;
            }
        } else {
            eprintln!("[sidecar] 网关 stdin 不可用，进入强制回收");
            Self::force_stop(child);
            return;
        }

        if Self::wait_for_graceful_exit(child) {
            return;
        }

        eprintln!(
            "[sidecar] 网关未在 {:?} 内优雅退出，进入强制回收",
            Self::GRACEFUL_SHUTDOWN_TIMEOUT
        );
        Self::force_stop(child);
    }

    #[cfg(windows)]
    fn release_job(&self) {
        if let Ok(mut guard) = self.job.lock() {
            let _ = guard.take();
        }
    }

    fn wait_for_graceful_exit(child: &mut Child) -> bool {
        let deadline = Instant::now() + Self::GRACEFUL_SHUTDOWN_TIMEOUT;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return true,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Self::REAP_POLL_INTERVAL);
                }
                Ok(None) => return false,
                Err(error) => {
                    eprintln!("[sidecar] 等待网关优雅退出失败：{error}");
                    return false;
                }
            }
        }
    }

    fn force_stop(child: &mut Child) {
        // Gateway 可能在 graceful wait 返回后刚好自然退出；再次检查确保不对
        // 已退出的子进程调用 kill。force-reap 仍限制在固定窗口内，避免关闭卡住。
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => {}
            Err(error) => {
                eprintln!("[sidecar] 检查网关退出状态失败：{error}");
            }
        }

        if let Err(error) = child.kill() {
            eprintln!("[sidecar] 强制停止网关失败：{error}");
        }
        Self::wait_for_exit(child);
    }

    fn wait_for_exit(child: &mut Child) {
        let deadline = Instant::now() + Self::FORCE_REAP_TIMEOUT;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Self::REAP_POLL_INTERVAL);
                }
                Ok(None) => {
                    eprintln!(
                        "[sidecar] 网关未在 {:?} 内退出，放弃等待以避免阻塞桌面关闭",
                        Self::FORCE_REAP_TIMEOUT
                    );
                    return;
                }
                Err(error) => {
                    eprintln!("[sidecar] 回收网关进程失败：{error}");
                    return;
                }
            }
        }
    }
}

impl Drop for GatewaySidecar {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct GatewayPort(Option<u16>);

#[derive(Debug, Serialize)]
struct GatewayConnection {
    port: u16,
    http_url: String,
    ws_url: String,
}

#[tauri::command]
fn gateway_connection(state: State<'_, GatewayPort>) -> Option<GatewayConnection> {
    let port = state.0?;
    Some(GatewayConnection {
        port,
        http_url: format!("http://localhost:{port}"),
        ws_url: format!("ws://localhost:{port}/ws"),
    })
}

fn gateway_sidecar_path(app: &AppHandle) -> Result<PathBuf, String> {
    let filename = if cfg!(windows) {
        "lexdistill-gateway.exe"
    } else {
        "lexdistill-gateway"
    };
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(filename));
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join(filename));
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| format!("网关 sidecar 不存在：{filename}"))
}

/// Dev 网关入口解析（纯函数，可单测）：
/// 仓库根/apps/gateway/src/sidecar.ts 存在即返回 bun 启动参数和工作目录。
/// 与生产同入口，网关改动即时生效，不再依赖预编译 sidecar 包的新鲜度
///（曾实测跑着 9/08 老包调新路由 404）。
fn dev_gateway_entry(repo_root: &std::path::Path) -> Option<(PathBuf, Vec<String>, PathBuf)> {
    let entry = PathBuf::from("apps")
        .join("gateway")
        .join("src")
        .join("sidecar.ts");
    if !repo_root.join(&entry).is_file() {
        return None;
    }
    Some((
        PathBuf::from("bun"),
        vec!["--watch".to_string(), entry.to_string_lossy().to_string()],
        repo_root.to_path_buf(),
    ))
}

/// Debug 桌面构建默认从仓库源码启动 Gateway；Release 默认走预编译 sidecar。
/// LEXDISTILL_GATEWAY_BUN=0 可在 Debug 下强制测试 sidecar；=1 可显式强制源码模式。
fn dev_gateway_command() -> Option<(PathBuf, Vec<String>, PathBuf)> {
    let use_source = match std::env::var("LEXDISTILL_GATEWAY_BUN")
        .or_else(|_| std::env::var("STUDY_STUDIO_GATEWAY_BUN"))
        .as_deref()
    {
        Ok("1") => true,
        Ok("0") => false,
        _ => cfg!(debug_assertions),
    };
    if !use_source {
        return None;
    }
    // dev 下 current_exe = <root>/apps/desktop/src-tauri/target/debug/<exe>，上溯 6 级到仓库根。
    let root = std::env::current_exe()
        .ok()?
        .ancestors()
        .nth(6)?
        .to_path_buf();
    dev_gateway_entry(&root)
}

/// 在随应用安装的 `pdf-runtime/pdfium` 目录下定位平台 PDFium 动态库，供 sidecar 启动期直接继承。
fn resolve_bundled_pdfium_lib(pdf_runtime_dir: &std::path::Path) -> Option<PathBuf> {
    let lib_name = if cfg!(windows) {
        "pdfium.dll"
    } else if cfg!(target_os = "macos") {
        "libpdfium.dylib"
    } else {
        "libpdfium.so"
    };
    let candidates = [
        pdf_runtime_dir.join("pdfium").join("lib").join(lib_name),
        pdf_runtime_dir.join("pdfium").join("bin").join(lib_name),
        pdf_runtime_dir.join("pdfium").join(lib_name),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

/// 拉起网关 sidecar；二进制缺失或启动失败只打日志，不阻塞壳启动
///（离线模式下前端走本地降级，见 `useGateway`）。
fn spawn_gateway_sidecar(app: &AppHandle, port: u16) {
    let Ok(db_path) = gateway_db_path(app) else {
        eprintln!("[sidecar] 无法定位学习库目录，已停止启动。");
        return;
    };
    if let Some(dir) = db_path.parent() {
        if let Err(e) = std::fs::create_dir_all(dir) {
            eprintln!("[sidecar] 创建应用数据目录失败：{e}");
            return;
        }
    }

    // Dev 覆盖优先：从仓库根运行 bun --watch，不要求预先编译 sidecar 二进制。
    // 生产与默认走预编译包（program = sidecar 二进制，无额外参数）。
    let (program, extra_args, working_dir) = match dev_gateway_command() {
        Some((program, args, working_dir)) => {
            println!("[sidecar] dev 模式：经 bun 现场拉起源码 sidecar（改动即时生效）");
            (program, args, Some(working_dir))
        }
        None => match gateway_sidecar_path(app) {
            Ok(path) => (path, Vec::new(), None),
            Err(e) => {
                eprintln!("[sidecar] {e}（请重新安装完整安装包）");
                return;
            }
        },
    };
    let pdf_runtime_dir = match &working_dir {
        Some(root) => root.join("apps/desktop/src-tauri/resources/pdf-runtime"),
        None => match app.path().resource_dir() {
            Ok(dir) => dir.join("pdf-runtime"),
            Err(error) => {
                eprintln!("[sidecar] 无法定位随应用安装的 PDF 组件：{error}");
                return;
            }
        },
    };
    let Ok(agent_host) = std::env::current_exe() else {
        eprintln!("[sidecar] 无法定位桌面 Agent 入口，网关没有启动。");
        return;
    };
    let mut command = Command::new(&program);
    command.env("LEXDISTILL_AGENT_HOST", agent_host);
    if let Some(dir) = working_dir {
        command.current_dir(dir);
    }
    if let Some(pdfium_lib) = resolve_bundled_pdfium_lib(&pdf_runtime_dir) {
        command.env("PDFIUM_LIB_PATH", pdfium_lib);
    }
    command
        .args(&extra_args)
        .env("LEXDISTILL_DB", &db_path)
        .env("STUDY_STUDIO_DB", &db_path)
        .env("LEXDISTILL_PDF_RUNTIME_DIR", &pdf_runtime_dir)
        .env("STUDY_STUDIO_PDF_RUNTIME_DIR", &pdf_runtime_dir)
        .env("GATEWAY_PORT", port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW); // 后台 sidecar 不创建控制台窗口
    let review_key = review_pipe::configure(&mut command);
    match command.spawn() {
        Ok(mut child) => {
            println!(
                "[sidecar] 网关已拉起（端口={}，库路径={}，程序={}{})",
                port,
                db_path.display(),
                program.display(),
                if extra_args.is_empty() {
                    String::new()
                } else {
                    format!(" {}", extra_args.join(" "))
                }
            );
            #[cfg(windows)]
            let job = match JobObject::attach_to_process(child.as_raw_handle()) {
                Ok(job) => job,
                Err(error) => {
                    eprintln!(
                        "[sidecar] 网关 Job Object 绑定失败：{error}；未受进程树治理，立即终止并回收"
                    );
                    reap_unprotected_child(child);
                    return;
                }
            };
            let stdout = child.stdout.take();
            if let Some(stderr) = child.stderr.take() {
                std::thread::spawn(move || {
                    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                        eprintln!("[gateway] {line}");
                    }
                });
            }
            #[cfg(windows)]
            let sidecar = GatewaySidecar::new_with_job(child, job);
            #[cfg(not(windows))]
            let sidecar = GatewaySidecar::new(child);
            if let Some(stdout) = stdout {
                review_pipe::listen(stdout, &sidecar.child, db_path, review_key);
            }
            app.manage(sidecar);
        }
        Err(e) => {
            eprintln!(
                "[sidecar] 网关启动失败：{e}（程序={}，前端将以降级离线模式运行）",
                program.display()
            );
        }
    }
}

#[cfg(windows)]
fn reap_unprotected_child(mut child: Child) {
    if let Err(error) = child.kill() {
        eprintln!("[sidecar] 回收未受 Job Object 保护的网关失败：{error}");
    }
    if let Err(error) = child.wait() {
        eprintln!("[sidecar] 等待未受保护网关退出失败：{error}");
    }
}

/// 构造 SQLite 伴生文件路径（直接追加 `-wal` / `-shm`，避免 `with_extension` 改写非 `.db` 文件名）。
mod backup;
use backup::BackupState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Private stdio workers must never initialize a window, a database or another Gateway.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-stdio")) {
        if !lexdistill_agent::run_stdio() {
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(BackupState::default())
        .manage(textbook_pdf::Inspections::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if window.state::<BackupState>().busy() || apkg::busy() {
                        api.prevent_close();
                        return;
                    }
                    updates::handle_close(window.app_handle(), api);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            updates::check_app_update,
            updates::prepare_app_update,
            updates::install_app_update,
            updates::set_install_on_close,
            platform_open_external_url,
            platform_clipboard_write_text,
            platform_save_text_file,
            backup::platform_backup_database,
            gateway_connection,
            tts::local_tts_defaults,
            curriculum::local_lessons,
            curriculum::local_complete_lesson,
            curriculum::local_curriculum_kana,
            curriculum::local_curriculum_hangul,
            curriculum::local_generate_content,
            curriculum::local_assess_practice,
            curriculum::local_kana_queue,
            curriculum::local_record_drill,
            curriculum::local_drill_words,
            curriculum::local_daily_plan,
            curriculum::local_update_warmup,
            curriculum::local_complete_plan_step,
            curriculum::local_practice_history,
            curriculum::local_news_topics,
            curriculum::local_generation_presets,
            curriculum::local_generation_suggestion,
            curriculum::local_generation_budget,
            curriculum::local_resolve_generation_preset,
            curriculum::local_generation,
            curriculum::local_generation_audio,
            curriculum::local_submit_generation_objective,
            curriculum::local_submit_generation_subjective,
            textbook_pdf::local_inspect_textbook,
            textbook_pdf::local_save_textbook_outline,
            textbook_pdf::local_cancel_textbook_inspection,
            curriculum::local_import_history,
            curriculum::imports::local_import_text,
            curriculum::imports::local_import_text_file,
            curriculum::imports::local_import_epub_file,
            curriculum::imports::local_import_mobi_file,
            curriculum::imports::local_import_document_path,
            curriculum::imports::local_import_web_article,
            curriculum::local_textbooks,
            curriculum::local_textbook_write,
            curriculum::local_assessment,
            curriculum::local_assessment_write,
            curriculum::local_reading_sets,
            curriculum::local_generate_reading,
            curriculum::local_submit_reading,
            curriculum::local_review_reading,
            curriculum::local_exam_board,
            curriculum::local_exam_review,
            curriculum::local_submit_exam,
            curriculum::local_practice_templates,
            curriculum::local_practice_proposal,
            curriculum::local_change_practice_template,
            curriculum::local_practice_runs,
            curriculum::local_start_placement,
            curriculum::local_submit_placement_answer,
            curriculum::local_finish_placement,
            curriculum::local_start_practice_run,
            curriculum::local_assemble_practice_run,
            curriculum::local_save_practice_draft,
            curriculum::local_submit_practice_objective,
            curriculum::local_submit_practice_subjective,
            curriculum::local_finalize_practice_run,
            curriculum::local_practice_run,
            curriculum::local_practice_run_items,
            curriculum::local_practice_summary,
            curriculum::local_mistakes,
            curriculum::local_retry_mistake,
            curriculum::local_questions,
            curriculum::local_submit_quiz_answer,
            curriculum::local_save_questions,
            curriculum::local_course_route,
            curriculum::local_level_info,
            local_review::local_learning_progress,
            local_review::local_activity_history,
            local_review::local_skill_radar,
            local_review::local_learning_analysis,
            local_review::local_encountered_terms,
            local_review::local_dictionary_history,
            local_review::local_dictionary_packages,
            local_review::local_update_dictionary_source,
            local_review::local_dictionary_lookup,
            dictionary::commands::local_full_lookup,
            dictionary::commands::local_term_examples,
            dictionary::commands::local_install_dictionary,
            dictionary::commands::local_import_dictionary,
            dictionary::commands::local_import_zip,
            local_review::local_collect_dictionary_entry,
            local_review::local_add_cards,
            apkg::local_analyze_apkg,
            apkg::local_import_apkg,
            apkg::local_export_apkg,
            anki::local_anki_status,
            anki::push::local_push_anki,
            anki::local_save_anki_settings,
            card_formats::local_card_formats,
            card_formats::local_save_card_format,
            card_formats::local_reset_card_format,
            card_formats::local_preview_card,
            practice::local_practice_collections,
            practice::local_practice_items,
            practice::local_practice_to_cards,
            local_review::local_backfill_encounters,
            local_review::local_pitch_lexicon,
            local_review::local_card_drafts,
            local_review::local_change_card_draft,
            local_review::local_propose_card_drafts,
            local_review::local_vocabulary,
            local_review::local_collect_vocabulary,
            local_review::local_wordlists,
            local_review::local_daily_pick,
            local_review::local_mark_card_studied,
            local_review::local_record_activity,
            local_review::local_save_profile,
            local_review::local_review_page,
            local_review::local_review_grade,
            platform_pick_file,
            platform_window_minimize,
            platform_window_toggle_maximize,
            platform_window_is_maximized,
            platform_window_close,
        ])
        .setup(|app| {
            #[cfg(target_os = "linux")]
            microphone_linux::install(app)?;
            if std::env::args_os().any(|arg| arg == "--review-only") {
                app.manage(GatewayPort(None));
                return Ok(());
            }
            let port = match pick_gateway_port() {
                Ok(port) => port,
                Err(message) => {
                    eprintln!("[sidecar] {message}");
                    return Ok(());
                }
            };
            app.manage(GatewayPort(Some(port)));
            spawn_gateway_sidecar(app.handle(), port);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LexDistill desktop application");
}

#[cfg(test)]
mod tests {
    use super::dev_gateway_entry;
    use super::GatewaySidecar;
    use std::io::Read;
    use std::process::{Child, Command};

    fn spawn_long_lived_child() -> Child {
        #[cfg(windows)]
        {
            Command::new("cmd")
                .args(["/C", "ping", "127.0.0.1", "-n", "6"])
                .spawn()
                .expect("spawn test child")
        }

        #[cfg(not(windows))]
        {
            Command::new("sh")
                .args(["-c", "sleep 5"])
                .spawn()
                .expect("spawn test child")
        }
    }

    fn spawn_graceful_child() -> Child {
        #[cfg(windows)]
        {
            Command::new("cmd")
                .args(["/C", "set /p line= & echo graceful"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .expect("spawn graceful test child")
        }

        #[cfg(not(windows))]
        {
            Command::new("sh")
                .args([
                    "-c",
                    "IFS= read -r line; printf graceful",
                    "lexdistill-graceful-test",
                ])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .expect("spawn graceful test child")
        }
    }

    #[test]
    fn shutdown_is_idempotent_and_reaps_the_owned_child() {
        let sidecar = GatewaySidecar::new(spawn_long_lived_child());

        sidecar.shutdown();
        sidecar.shutdown();

        assert!(sidecar.child.lock().expect("sidecar lock").is_none());
    }

    #[test]
    fn shutdown_does_not_wait_for_a_child_that_already_exited() {
        let mut child = Command::new(if cfg!(windows) { "cmd" } else { "true" });
        #[cfg(windows)]
        let child = child.args(["/C", "exit", "0"]);
        let mut child = child.spawn().expect("spawn exited test child");
        let _ = child.wait();

        let sidecar = GatewaySidecar::new(child);
        sidecar.shutdown();

        assert!(sidecar.child.lock().expect("sidecar lock").is_none());
    }

    #[test]
    fn dev_gateway_entry_resolves_bun_sidecar_only_when_present() {
        // 仓库根不存在 sidecar.ts → None（生产路径不受影响）。
        assert!(dev_gateway_entry(std::path::Path::new("/nonexistent-root-xyz")).is_none());
        // 用当前仓库真实布局断言（本文件即在 apps/desktop/src-tauri/src 下）。
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let repo_root = manifest
            .ancestors()
            .nth(3)
            .expect("src-tauri 上溯 3 级应为仓库根");
        let (program, args, working_dir) =
            dev_gateway_entry(repo_root).expect("仓库应含 apps/gateway/src/sidecar.ts");
        assert_eq!(program.to_string_lossy(), "bun");
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "--watch");
        let expected_entry = std::path::Path::new("apps")
            .join("gateway")
            .join("src")
            .join("sidecar.ts");
        assert_eq!(std::path::Path::new(&args[1]), expected_entry);
        assert_eq!(working_dir, repo_root);
    }

    #[test]
    fn shutdown_allows_gateway_cancellation_and_cleanup() {
        // Active turns and the client pool can each need two five-second waits.
        assert!(GatewaySidecar::GRACEFUL_SHUTDOWN_TIMEOUT >= std::time::Duration::from_secs(20));
    }

    #[test]
    fn shutdown_uses_graceful_stdin_before_kill_fallback() {
        let mut child = spawn_graceful_child();
        let mut stdout = child.stdout.take().expect("graceful child stdout");
        let output_reader = std::thread::spawn(move || {
            let mut output = String::new();
            stdout
                .read_to_string(&mut output)
                .expect("read graceful child stdout");
            output
        });
        let sidecar = GatewaySidecar::new(child);

        sidecar.shutdown();

        assert_eq!(
            output_reader.join().expect("join stdout reader").trim(),
            "graceful"
        );
    }
}
