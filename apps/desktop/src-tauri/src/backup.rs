use super::learning_db_path;
use lexdistill_storage::snapshot;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

#[derive(Default)]
pub struct BackupState(Mutex<()>);

impl BackupState {
    pub fn busy(&self) -> bool {
        matches!(self.0.try_lock(), Err(std::sync::TryLockError::WouldBlock))
    }
}

fn backup_error(error: snapshot::Error) -> String {
    match error {
        snapshot::Error::UnsafeDestination => "请选择新的备份文件，避开原库和已有数据库日志。",
        snapshot::Error::Busy => "学习库忙或备份超时，请稍后重试。",
        _ => "备份未完成，请检查学习库、保存权限和磁盘空间。",
    }
    .into()
}

fn save(app: AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<BackupState>();
    let _guard = state.0.try_lock().map_err(|_| "已有备份正在进行。")?;
    let src = learning_db_path(&app)?;
    if !src.is_file() {
        return Err("未找到学习数据库。".into());
    }
    let dest = app
        .dialog()
        .file()
        .set_file_name("lexdistill-backup.db")
        .add_filter("SQLite 数据库", &["db"])
        .blocking_save_file();
    let dest = match dest {
        None => return Ok(None),
        Some(FilePath::Path(path)) => path,
        _ => return Err("请选择本机文件。".into()),
    };
    let path = dest.to_str().ok_or("备份文件名无效。")?;
    snapshot::backup(&src, &dest).map_err(backup_error)?;
    Ok(Some(path.to_owned()))
}

#[tauri::command]
pub async fn platform_backup_database(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || save(app))
        .await
        .map_err(|_| "备份任务异常结束。")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backup_errors_offer_safe_actions_without_internal_paths() {
        assert!(backup_error(snapshot::Error::UnsafeDestination).contains("原库"));
        assert!(backup_error(snapshot::Error::Busy).contains("重试"));
        let err = std::io::Error::other("private-path");
        assert!(!backup_error(err.into()).contains("private-path"));
    }

    #[test]
    fn prevents_close_only_while_backup_is_owned() {
        let state = BackupState::default();
        let guard = state.0.lock().unwrap();
        assert!(state.busy());
        drop(guard);
        assert!(!state.busy());
    }
}
