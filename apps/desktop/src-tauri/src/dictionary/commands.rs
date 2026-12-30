use super::{catalog, install_builtin, install_custom, now, Language, Package, OWNER};
use crate::learning_db_path;
use lexdistill_storage::desktop::dictionary_lookup::full::{Examples, Request, ResultPage, Term};
use std::{
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{
    ipc::{InvokeBody, Request as IpcRequest},
    AppHandle,
};

#[tauri::command]
pub async fn local_full_lookup(app: AppHandle, request: Request) -> Result<ResultPage, String> {
    let path = learning_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .full_lookup(&path, OWNER, request, now()?)
            .map_err(|_| "本机查词或记录保存失败，请检查输入和学习库后重试。".to_owned())
    })
    .await
    .map_err(|_| "本机查词任务异常结束。")?
}

#[tauri::command]
pub async fn local_term_examples(app: AppHandle, term: Term) -> Result<Examples, String> {
    let path = learning_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .term_examples(&path, term)
            .map_err(|_| "无法读取本机例句，请检查学习库。".to_owned())
    })
    .await
    .map_err(|_| "例句读取任务异常结束。")?
}

pub(super) const MAX: usize = 500 * 1024 * 1024;
static BUSY: AtomicBool = AtomicBool::new(false);
struct Install;
impl Install {
    fn begin() -> Result<Self, String> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| "已有词典正在安装，请稍后重试。".into())
    }
}
impl Drop for Install {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn local_install_dictionary(
    app: AppHandle,
    package_id: String,
) -> Result<Package, String> {
    let task = Install::begin()?;
    let path = learning_db_path(&app)?;
    let c = catalog()?;
    let manifest = c
        .dictionary_manifest(&package_id)
        .ok_or("词典包不在内置目录中。")?;
    let data = super::download::fetch(manifest.url(), false).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _task = task;
        install_builtin(c, &path, &package_id, &data)
    })
    .await
    .map_err(|_| "词典安装任务异常结束。")?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    FilePath(String),
    Url(String),
}

fn read_zip(path: &Path) -> Result<Vec<u8>, String> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
    {
        return Err("请选择本机 ZIP 词典文件。".into());
    }
    let meta = path
        .symlink_metadata()
        .map_err(|_| "词典文件不存在或不可读。")?;
    if !meta.is_file() || !(1..=MAX as u64).contains(&meta.len()) {
        return Err("词典文件无效或超过 500 MB。".into());
    }
    let mut data = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(MAX as u64 + 1).read_to_end(&mut data))
        .map_err(|_| "读取词典文件失败。")?;
    if data.len() as u64 != meta.len() {
        return Err("读取期间文件大小改变，请重新选择。".into());
    }
    Ok(data)
}

#[tauri::command]
pub async fn local_import_dictionary(
    app: AppHandle,
    language: Language,
    source: Source,
) -> Result<Package, String> {
    let task = Install::begin()?;
    let path = learning_db_path(&app)?;
    let (data, origin) = match source {
        Source::FilePath(file) => (
            tauri::async_runtime::spawn_blocking(move || read_zip(Path::new(&file)))
                .await
                .map_err(|_| "词典文件读取任务异常结束。")??,
            String::from("local-file"),
        ),
        Source::Url(url) => {
            let data = super::download::fetch(&url, true).await?;
            (
                data,
                url.split(['?', '#']).next().unwrap_or_default().to_owned(),
            )
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _task = task;
        install_custom(catalog()?, &path, language, &data, &origin)
    })
    .await
    .map_err(|_| "词典导入任务异常结束。")?
}

#[tauri::command]
pub async fn local_import_zip(app: AppHandle, request: IpcRequest<'_>) -> Result<Package, String> {
    let task = Install::begin()?;
    let path = learning_db_path(&app)?;
    let language = match request
        .headers()
        .get("x-dictionary-language")
        .and_then(|v| v.to_str().ok())
    {
        Some("ja") => Language::Ja,
        Some("en") => Language::En,
        Some("ko") => Language::Ko,
        _ => return Err("请选择词典语种。".into()),
    };
    let data = match request.body() {
        InvokeBody::Raw(bytes) if (1..=MAX).contains(&bytes.len()) => bytes.clone(),
        _ => return Err("词典文件无效或超过 500 MB。".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _task = task;
        install_custom(catalog()?, &path, language, &data, "local-file")
    })
    .await
    .map_err(|_| "词典导入任务异常结束。")?
}
