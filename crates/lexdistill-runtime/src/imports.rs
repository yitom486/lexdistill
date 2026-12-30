//! The host authorizes files and fetches URLs. Only validated content reaches storage.
use crate::{OWNER, curriculum::run};
#[cfg(feature = "documents")]
use lexdistill_storage::desktop::textbooks::DocumentImport;
#[cfg(feature = "epub")]
use lexdistill_storage::desktop::textbooks::EpubImport;
use lexdistill_storage::desktop::textbooks::TextImport;
use serde_json::{Value, json};
use std::path::Path;

fn receipt(data: Value) -> Value {
    json!({"userId":OWNER,"data":data})
}

pub fn text(path: &Path, request: TextImport) -> Result<Value, String> {
    run(path, |c, path, ms| c.import_text(path, OWNER, request, ms)).map(receipt)
}

#[cfg(feature = "epub")]
pub fn epub(path: &Path, book: EpubImport) -> Result<Value, String> {
    run(path, |c, path, ms| c.import_epub(path, OWNER, book, ms)).map(receipt)
}

#[cfg(feature = "documents")]
pub fn document(path: &Path, book: DocumentImport) -> Result<Value, String> {
    run(path, |c, path, ms| c.import_document(path, OWNER, book, ms)).map(receipt)
}

#[cfg(feature = "documents")]
pub fn web_article(
    path: &Path,
    host: &str,
    text: &str,
    plain: bool,
    request_id: String,
) -> Result<Value, String> {
    run(path, |c, path, ms| {
        let book = DocumentImport::from_web(host, text, plain, request_id)?;
        c.import_document(path, OWNER, book, ms)
    })
    .map(receipt)
}
