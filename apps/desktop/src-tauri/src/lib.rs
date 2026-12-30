mod anki;
mod apkg;
mod card_formats;
mod curriculum;
mod dictionary;
mod local_review;
#[cfg(target_os = "linux")]
mod microphone_linux;
mod pdf_scan;
mod pdf_text;
mod practice;
mod public_http;
mod review_pipe;
mod store_task;
mod textbook_pdf;
mod tts;
mod tutor;
mod updates;
mod web_import;

use std::path::PathBuf;
use tauri::{AppHandle, Manager};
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

/// Preserve the published database location across the runtime change.
fn learning_db_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("lexdistill.db"))
        .map_err(|_| "无法定位学习库目录。".to_string())
}

mod backup;
use backup::BackupState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Private stdio workers must never initialize a window, a database or the desktop app.
    let mode = std::env::args_os().nth(1);
    let render = mode.as_deref() == Some(std::ffi::OsStr::new("--pdf-render-stdio"));
    if render || mode.as_deref() == Some(std::ffi::OsStr::new("--pdf-text-stdio")) {
        if !pdf_text::worker(render) {
            std::process::exit(1);
        }
        return;
    }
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(BackupState::default())
        .manage(textbook_pdf::Inspections::default())
        .manage(pdf_scan::Scans::default())
        .manage(tts::Requests::default())
        .manage(tutor::Sessions::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<tutor::Sessions>().shutdown();
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if window.state::<BackupState>().busy()
                        || apkg::busy()
                        || window.state::<pdf_scan::Scans>().busy()
                    {
                        api.prevent_close();
                        return;
                    }
                    updates::handle_close(window.app_handle(), api);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            tutor::local_tutor,
            pdf_scan::local_pdf_scan,
            updates::check_app_update,
            updates::prepare_app_update,
            updates::install_app_update,
            updates::set_install_on_close,
            platform_open_external_url,
            platform_clipboard_write_text,
            platform_save_text_file,
            backup::platform_backup_database,
            tts::local_tts_defaults,
            tts::local_synthesize_speech,
            tts::local_stop_speech,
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
            curriculum::imports::local_import_pdftext_file,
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
            apkg::local_cancel_apkg_import,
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LexDistill desktop application");
}
