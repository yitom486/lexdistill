use lexdistill_runtime::pdf_worker::parse;
use lexdistill_storage::desktop::{catalog::PrepareError, textbooks::DocumentImport};
use std::path::Path;

pub fn read(path: &Path, id: String) -> Result<DocumentImport, PrepareError> {
    DocumentImport::from_pdf_file(path, id, |bytes| {
        let (_sender, cancelled) = tokio::sync::watch::channel(false);
        tauri::async_runtime::block_on(parse(bytes, None, cancelled))
    })
}
