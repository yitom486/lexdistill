//! Native paths, owner identity and the operation lifetime stay in the host.
use crate::learning_db_path;
use lexdistill_runtime::{catalog, now, OWNER};
use lexdistill_storage::desktop::card_formats::apkg::{
    Analysis, Export, Exported, Import, ImportControl, Imported,
};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

use uuid::Uuid;

enum Transfer {
    Other,
    Import(Uuid, ImportControl),
}

static TRANSFER: Mutex<Option<Transfer>> = Mutex::new(None);

pub(super) fn busy() -> bool {
    TRANSFER.lock().unwrap().is_some()
}

// Keep the slot until the blocking worker finishes, even if the caller disconnects.
struct Active;
impl Active {
    fn acquire(job: Transfer) -> Result<Self, String> {
        let mut slot = TRANSFER.lock().unwrap();
        if slot.is_some() {
            return Err("已有 APKG 任务正在处理。".into());
        }
        *slot = Some(job);
        Ok(Self)
    }
}
impl Drop for Active {
    fn drop(&mut self) {
        *TRANSFER.lock().unwrap() = None;
    }
}

#[tauri::command]
pub fn local_cancel_apkg_import(request_id: Uuid) -> bool {
    matches!(TRANSFER.lock().unwrap().as_ref(), Some(Transfer::Import(id, control)) if *id == request_id && control.cancel())
}

async fn run<T: Send + 'static>(
    job: Transfer,
    op: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let active = Active::acquire(job)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = active;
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
    run(Transfer::Other, move || {
        catalog()?
            .analyze_apkg(&file_path)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn local_import_apkg(
    app: AppHandle,
    request: Import,
    request_id: Uuid,
) -> Result<Imported, String> {
    let control = ImportControl::default();
    run(Transfer::Import(request_id, control.clone()), move || {
        catalog()?
            .import_apkg_controlled(
                &learning_db_path(&app)?,
                OWNER,
                &media_root(&app)?,
                request,
                now()?,
                &control,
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
    run(Transfer::Other, move || {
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
            .export_apkg(&learning_db_path(&app)?, OWNER, &dest, request, now()?)
            .map(Some)
            .map_err(|e| e.to_string())
    })
    .await
}

#[test]
fn cancel_only_the_matching_import_and_hold_slot_until_cleanup() {
    let id = Uuid::new_v4();
    let guard = Active::acquire(Transfer::Import(id, ImportControl::default())).unwrap();
    assert!(busy());
    assert!(!local_cancel_apkg_import(Uuid::new_v4()));
    assert!(local_cancel_apkg_import(id));
    assert!(!local_cancel_apkg_import(id));
    assert!(Active::acquire(Transfer::Other).is_err());
    drop(guard);
    assert!(!busy());
    let _next = Active::acquire(Transfer::Other).unwrap();
    assert!(!local_cancel_apkg_import(id));
}
