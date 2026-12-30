//! The desktop host owns path selection and scheduling for local storage work.
use crate::learning_db_path;
use std::path::Path;
use tauri::AppHandle;

pub(super) async fn run<T: Send + 'static>(
    app: AppHandle,
    failure: &'static str,
    operation: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = learning_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || operation(&path))
        .await
        .map_err(|_| failure)?
}

// Only for one-to-one calls. File selection, binary replies and other IPC
// conversions stay explicit in the host. Argument names are part of the UI API.
macro_rules! commands {
    ($(
        $name:ident($($arg:ident: $ty:ty),*) -> $result:ty
            => $service:path, $failure:expr;
    )+) => {$(
        #[tauri::command]
        pub async fn $name(app: tauri::AppHandle, $($arg: $ty),*) -> Result<$result, String> {
            $crate::store_task::run(app, $failure, move |path| $service(path $(, $arg)*)).await
        }
    )+};
}
pub(super) use commands;
