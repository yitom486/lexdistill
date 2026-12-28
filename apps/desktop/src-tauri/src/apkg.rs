//! Native paths, owner identity and the operation lifetime stay in the host.
use crate::{
    gateway_db_path,
    local_review::{catalog, now, OWNER},
};
use lexdistill_storage::desktop::card_formats::apkg::{
    Analysis, Export, Exported, Import, Imported,
};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

static TRANSFER: Mutex<()> = Mutex::new(());
pub(super) fn busy() -> bool {
    TRANSFER.try_lock().is_err()
}

async fn run<T: Send + 'static>(
    op: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TRANSFER
            .try_lock()
            .map_err(|_| "已有 APKG 任务正在处理。")?;
        op()
    })
    .await
    .map_err(|_| "APKG 文件处理任务异常结束。")?
}

fn media_root(app: &AppHandle) -> Result<PathBuf, String> {
    for key in ["LEXDISTILL_RUNTIME_DIR", "STUDY_STUDIO_RUNTIME_DIR"] {
        if let Ok(dir) = std::env::var(key) {
            if !dir.trim().is_empty() {
                return Ok(PathBuf::from(dir.trim()).join("media"));
            }
        }
    }
    let home = app.path().home_dir().map_err(|_| "无法定位媒体库。")?;
    let current = home.join(".lexdistill/runtime");
    let old = home.join(".study-studio/runtime");
    let root = if !current.exists() && old.exists() {
        old
    } else {
        current
    };
    Ok(root.join("media"))
}

#[tauri::command]
pub async fn local_analyze_apkg(file_path: PathBuf) -> Result<Analysis, String> {
    run(move || {
        catalog()?
            .analyze_apkg(&file_path)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn local_import_apkg(app: AppHandle, request: Import) -> Result<Imported, String> {
    run(move || {
        catalog()?
            .import_apkg(
                &gateway_db_path(&app)?,
                OWNER,
                &media_root(&app)?,
                request,
                now()?,
            )
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn local_export_apkg(
    app: AppHandle,
    request: Export,
) -> Result<Option<Exported>, String> {
    run(move || {
        let path = app
            .dialog()
            .file()
            .set_file_name("LexDistill.apkg")
            .add_filter("Anki 牌组", &["apkg"])
            .blocking_save_file();
        let mut dest = match path {
            None => return Ok(None),
            Some(FilePath::Path(path)) => path,
            _ => return Err("请选择本机文件。".into()),
        };
        if dest.extension().is_none() {
            dest.set_extension("apkg");
        }
        catalog()?
            .export_apkg(&gateway_db_path(&app)?, OWNER, &dest, request, now()?)
            .map(Some)
            .map_err(|e| e.to_string())
    })
    .await
}
