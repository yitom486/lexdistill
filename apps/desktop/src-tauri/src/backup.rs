use super::{dev_gateway_command, gateway_db_path, gateway_sidecar_path, GatewaySidecar};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

#[derive(Default)]
pub struct BackupState(Mutex<()>);

impl BackupState {
    pub fn busy(&self) -> bool {
        matches!(self.0.try_lock(), Err(std::sync::TryLockError::WouldBlock))
    }
}

fn backup_result(code: Option<i32>, bytes: u64) -> Result<(), String> {
    match code {
        Some(0) if bytes > 0 => Ok(()),
        Some(2) => Err("请选择新的备份文件，避开原库和已有数据库日志。".into()),
        Some(3) => Err("学习库正在写入，请稍后重试。".into()),
        _ => Err("备份未完成，请检查学习库、保存权限和磁盘空间。".into()),
    }
}

fn save(app: AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<BackupState>();
    let _guard = state.0.try_lock().map_err(|_| "已有备份正在进行。")?;
    let src = gateway_db_path(&app)?;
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
    // 一次性进程只做快照，开发态也不能带 --watch。
    let mut command = if let Some((program, args, root)) = dev_gateway_command() {
        let mut cmd = Command::new(program);
        cmd.current_dir(root)
            .args(args.iter().filter(|a| a.as_str() != "--watch"));
        cmd
    } else {
        Command::new(gateway_sidecar_path(&app)?)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(super::CREATE_NO_WINDOW);
    }
    let mut child = command
        .arg("--backup-database")
        .arg(src)
        .arg(&dest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动随应用安装的备份工具。")?;
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = dest.metadata().map(|m| m.len()).unwrap_or(0);
                backup_result(status.code(), bytes)?;
                return Ok(Some(path.to_owned()));
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                GatewaySidecar::force_stop(&mut child);
                return Err("无法确认备份完成，请检查目标文件。".into());
            }
        }
    }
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
    fn requires_successful_exit_and_nonempty_output() {
        assert!(backup_result(Some(0), 4096).is_ok());
        assert!(backup_result(Some(0), 0).is_err());
        for code in [None, Some(1), Some(2), Some(3)] {
            assert!(backup_result(code, 4096).is_err());
        }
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
