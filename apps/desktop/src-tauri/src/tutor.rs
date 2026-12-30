//! Window authorization and dispatch only. Session state lives in the shared Rust service.
pub use lexdistill_runtime::tutor::{agent_command, Report, Request, Sessions};
use lexdistill_storage::desktop::cards::Language;
use tauri::Manager;

#[tauri::command]
pub async fn local_tutor(
    window: tauri::Window,
    sessions: tauri::State<'_, Sessions>,
    language: Language,
    request: Request,
) -> Result<Report, String> {
    if window.label() != "main" {
        return Err("此窗口不能操作导师会话。".into());
    }
    let path = super::learning_db_path(window.app_handle())?;
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sessions.apply(&path, language, request))
        .await
        .map_err(|_| "导师会话任务异常。")?
        .map_err(str::to_owned)
}
