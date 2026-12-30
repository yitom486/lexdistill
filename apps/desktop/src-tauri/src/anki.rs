//! Tauri only resolves the local profile and schedules blocking database work.
use crate::learning_db_path;
use lexdistill_runtime::anki::{
    push::{send, Push, Receipt},
    read_settings, save_settings, status, Patch, Status,
};
use lexdistill_storage::desktop::card_formats::anki::Settings;
use tauri::AppHandle;

#[tauri::command]
pub async fn local_save_anki_settings(app: AppHandle, patch: Patch) -> Result<Settings, String> {
    let path = learning_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || save_settings(&path, patch))
        .await
        .map_err(|_| "Anki 设置保存任务异常结束。")?
}

#[tauri::command]
pub async fn local_anki_status(app: AppHandle) -> Result<Status, String> {
    let path = learning_db_path(&app)?;
    let settings = tauri::async_runtime::spawn_blocking(move || read_settings(&path))
        .await
        .map_err(|_| "Anki 设置读取任务异常结束。")??;
    status(settings).await
}

#[tauri::command]
pub async fn local_push_anki(app: AppHandle, request: Push) -> Result<Receipt, String> {
    send(learning_db_path(&app)?, request).await
}
