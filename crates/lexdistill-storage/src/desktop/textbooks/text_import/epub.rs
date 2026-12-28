//! A native picker owns the file selection. Only the extracted lessons go to SQLite.
mod archive;
mod xml;
use super::{Catalog, Material, PrepareError, file};
use archive::{Archive, resolve};
use serde_json::Value;
use std::path::Path;

type Result<T> = std::result::Result<T, PrepareError>;
fn invalid(message: &'static str) -> PrepareError {
    PrepareError::TextImport(message)
}

pub struct EpubImport {
    request_id: String,
    filename: String,
    title: String,
    chapters: Vec<String>,
}

impl EpubImport {
    pub fn from_file(path: &Path, request_id: String) -> Result<Self> {
        let filename = file::filename(path)?;
        if !Path::new(filename.trim_start())
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("epub"))
        {
            return Err(invalid("请选择名称非空的 EPUB 文件。"));
        }
        let bytes = file::read_file(
            path,
            100 * 1024 * 1024,
            "EPUB 文件超过 100 MB，请分册导入。",
        )?;
        let mut zip = Archive::new(bytes)?;
        let container = zip.read("META-INF/container.xml")?;
        let doc = xml::parse(&container)?;
        let path = doc
            .descendants()
            .find(|n| n.has_tag_name("rootfile"))
            .and_then(|n| n.attribute("full-path"))
            .ok_or_else(|| invalid("EPUB 缺少 OPF 入口。"))?;
        let opf = resolve("", path)?;
        let package = xml::package(&zip.read(&opf)?, &opf)?;
        let mut labels = std::collections::HashMap::new();
        for (entry, ncx) in [(package.ncx, true), (package.nav, false)] {
            if let Some(path) = entry
                && zip.contains(&path)
            {
                labels = xml::labels(&zip.read(&path)?, &path, ncx)?;
                if !labels.is_empty() {
                    break;
                }
            }
        }
        let mut chapters = Vec::new();
        let mut units = package.title.encode_utf16().count() + 2;
        for path in package.chapters {
            let text = xml::markdown(&zip.read(&path)?, labels.get(&path))?;
            if text.is_empty() {
                continue;
            }
            units += 2 + text.encode_utf16().count();
            if units > 2 * 1024 * 1024 {
                return Err(invalid(
                    "EPUB 正文超过 2,097,152 个 UTF-16 单元，请分册导入。",
                ));
            }
            chapters.push(text);
        }
        if chapters.is_empty() {
            return Err(invalid("EPUB 没有可读的正文。"));
        }
        Ok(Self {
            request_id,
            filename: filename.into(),
            title: package.title,
            chapters,
        })
    }
}

impl Catalog {
    pub fn import_epub(
        &self,
        path: &Path,
        user: &str,
        input: EpubImport,
        ms: i64,
    ) -> Result<Value> {
        let text = format!("# {}\n\n{}", input.title, input.chapters.join("\n\n"));
        self.save_material(
            path,
            user,
            Material {
                title: &input.title,
                filename: input.filename.trim(),
                request_id: &input.request_id,
                text: &text,
                publisher: super::EPUB,
                chapters: Some(&input.chapters),
            },
            ms,
        )
    }
}
