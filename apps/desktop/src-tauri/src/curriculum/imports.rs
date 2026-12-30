//! A file can only be read after selection or explicit native confirmation.
use super::FAILURE;
use crate::store_task::run;
use lexdistill_runtime::imports;
use lexdistill_storage::desktop::{
    catalog::PrepareError,
    textbooks::{DocumentImport, EpubImport, TextImport},
};
use serde_json::Value;
use std::{path::Path, sync::Mutex};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons};

static PICKER: Mutex<()> = Mutex::new(());
const BUSY: &str = "已有教材文件正在选择或读取。";

fn validate_id(id: &str) -> Result<(), String> {
    if !uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id) {
        return Err("教材导入请求编号无效，请重试。".into());
    }
    Ok(())
}
/// The host selects and reads a single file. IPC never supplies a path.
pub(crate) async fn pick_book<T: Send + 'static>(
    window: tauri::Window,
    request_id: String,
    title: &'static str,
    label: &'static str,
    extensions: &'static [&'static str],
    read: fn(&Path, String) -> Result<T, PrepareError>,
) -> Result<Option<T>, String> {
    validate_id(&request_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _picker = PICKER.try_lock().map_err(|_| BUSY)?;
        let picker = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .add_filter(label, extensions);
        // GTK globs are case sensitive. Rust validates mixed-case extensions.
        #[cfg(target_os = "linux")]
        let picker = picker.add_filter("所有文件", &["*"]);
        match picker.blocking_pick_file() {
            None => Ok(None),
            Some(FilePath::Path(path)) => {
                read(&path, request_id).map(Some).map_err(|e| e.to_string())
            }
            Some(FilePath::Url(_)) => Err("请选择本机教材文件。".to_owned()),
        }
    })
    .await
    .map_err(|_| "无法打开教材文件选择器，请重试。")?
}

#[tauri::command]
pub async fn local_import_text_file(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let chosen = pick_book(
        window,
        request_id,
        "选择并导入 UTF-8 文本教材",
        "TXT / Markdown",
        TextImport::EXTENSIONS,
        TextImport::from_file,
    )
    .await?;
    match chosen {
        Some(request) => local_import_text(app, request).await.map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn local_import_epub_file(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let Some(book) = pick_book(
        window,
        request_id,
        "选择并导入 EPUB 教材",
        "EPUB",
        &["epub"],
        EpubImport::from_file,
    )
    .await?
    else {
        return Ok(None);
    };
    run(app, FAILURE, move |path| {
        imports::epub(path, book).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn local_import_text(
    app: AppHandle,
    request: TextImport,
) -> Result<serde_json::Value, String> {
    run(app, FAILURE, move |path| imports::text(path, request)).await
}

async fn save(app: AppHandle, book: Option<DocumentImport>) -> Result<Option<Value>, String> {
    let Some(book) = book else {
        return Ok(None);
    };
    run(app, FAILURE, move |path| {
        imports::document(path, book).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn local_import_mobi_file(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
) -> Result<Option<Value>, String> {
    let book = pick_book(
        window,
        request_id,
        "选择并导入未加密的 MOBI 教材",
        "MOBI / AZW",
        DocumentImport::MOBI_EXTENSIONS,
        DocumentImport::from_mobi_file,
    )
    .await?;
    save(app, book).await
}

#[tauri::command]
pub async fn local_import_pdftext_file(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
) -> Result<Option<Value>, String> {
    let book = pick_book(
        window,
        request_id,
        "选择并导入文字 PDF",
        "PDF",
        &["pdf"],
        crate::pdf_text::read,
    )
    .await?;
    save(app, book).await
}

fn manual_path(raw: &str) -> Result<&Path, String> {
    let path = Path::new(raw);
    if !path.is_absolute()
        || raw.starts_with("//")
        || raw.starts_with("\\\\")
        || raw.len() > 4096
        || raw
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("请填写本机文档的完整绝对路径。".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn local_import_document_path(
    app: AppHandle,
    window: tauri::Window,
    request_id: String,
    file_path: String,
) -> Result<Option<Value>, String> {
    validate_id(&request_id)?;
    let book = tauri::async_runtime::spawn_blocking(move || {
        let _picker = PICKER.try_lock().map_err(|_| BUSY)?;
        let path = manual_path(&file_path)?;
        let approved = window
            .dialog()
            .message(format!("读取以下文件并保存到本机教材库？\n\n{file_path}"))
            .title("确认导入教材")
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "导入".into(),
                "取消".into(),
            ))
            .blocking_show();
        if !approved {
            return Ok::<_, String>(None);
        }
        let read = if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        {
            crate::pdf_text::read
        } else {
            DocumentImport::from_file
        };
        read(path, request_id).map(Some).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "无法读取本机教材，请重试。")??;
    save(app, book).await
}

#[tauri::command]
pub async fn local_import_web_article(
    app: AppHandle,
    request_id: String,
    url: String,
) -> Result<Value, String> {
    static READER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    validate_id(&request_id)?;
    let _permit = READER.try_acquire().map_err(|_| "已有网页正在导入。")?;
    let page = crate::web_import::fetch(&url).await?;
    run(app, FAILURE, move |path| {
        imports::web_article(path, &page.host, &page.text, page.plain, request_id)
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_paths_never_follow_network_or_ambiguous_names() {
        for s in [
            "relative.txt",
            "//server/share/book.txt",
            r"\\server\book.mobi",
            "/data/../secret.md",
            "/book\nname.md",
            "/folder/\u{202e}txt.mobi",
        ] {
            assert!(manual_path(s).is_err());
        }
        assert!(manual_path(std::env::temp_dir().join("lesson 1.md").to_str().unwrap()).is_ok());
        assert!(validate_id("invalid").is_err());
    }
}
