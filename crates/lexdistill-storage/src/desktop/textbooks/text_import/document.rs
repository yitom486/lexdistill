//! Documents can only be constructed from host-approved files or a checked response.
//! Never deserialize file types, web publishers or article bodies from IPC.
use super::{
    Catalog, EpubImport, MOBI, Material, PrepareError, TextImport, WEB, file, mobi, prefix,
    validate_text,
};
use dom_smoothie::{Config, Readability, TextMode, dom_query::Document};
use serde_json::Value;
use std::path::Path;

type Result<T> = std::result::Result<T, PrepareError>;
const EMPTY: &str = "网页中没有足够的可读正文，请换一篇再试。";
pub struct DocumentImport(Source);

enum Source {
    Text(TextImport),
    Epub(EpubImport),
    Extracted {
        request_id: String,
        filename: String,
        title: String,
        body: String,
        publisher: &'static str,
    },
}

pub(super) fn html(raw: &str) -> Result<Document> {
    if raw.bytes().filter(|b| *b == b'<').take(100_001).count() > 100_000 {
        return Err(PrepareError::TextImport("文档结构过大，请选择较小的文档。"));
    }
    let doc = Document::from(raw);
    if doc
        .select("*")
        .nodes()
        .iter()
        .any(|n| n.ancestors_it(Some(100)).nth(96).is_some())
    {
        return Err(PrepareError::TextImport("文档嵌套过深。"));
    }
    doc.select("nav,script,style,svg,iframe,noscript,template,form,aside,[hidden]")
        .remove();
    Ok(doc)
}

fn article(raw: &str) -> Result<(String, String)> {
    let doc = html(raw)?;
    let title = doc
        .select_single("title")
        .text()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let fallback = doc
        .try_select("article")
        .or_else(|| doc.try_select("main"))
        .unwrap_or_else(|| doc.select("body"))
        .formatted_text()
        .to_string();
    let config = Config {
        max_elements_to_parse: 100_000,
        disable_json_ld: true,
        char_threshold: 180,
        text_mode: TextMode::Formatted,
        ..Default::default()
    };
    let body = Readability::with_document(doc, None, Some(config))
        .and_then(|mut r| r.parse())
        .ok()
        .map(|a| a.text_content.to_string())
        .filter(|s| s.trim().encode_utf16().count() >= 180)
        .unwrap_or(fallback);
    Ok((title, body))
}

fn excerpt(text: &str) -> Result<String> {
    let text = text.trim();
    if text.contains('\0') || text.encode_utf16().count() < 180 {
        return Err(PrepareError::TextImport(EMPTY));
    }
    let limited = prefix(text, 20_000);
    if limited == text {
        return Ok(text.to_owned());
    }
    let end = ["。", ". ", "！", "？", "\n\n"]
        .into_iter()
        .filter_map(|s| limited.rfind(s).map(|i| i + s.len()))
        .max();
    if let Some(i) = end
        && limited[..i].encode_utf16().count() > 11_000
    {
        return Ok(limited[..i].trim_end().into());
    }
    Ok(format!("{}…", prefix(limited, 19_999).trim_end()))
}

impl DocumentImport {
    pub const MOBI_EXTENSIONS: &'static [&'static str] = &["mobi", "azw"];

    pub fn from_file(path: &Path, request_id: String) -> Result<Self> {
        let filename = file::filename(path)?.trim_start();
        let ext = Path::new(filename)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        Ok(Self(match ext.as_str() {
            "epub" => Source::Epub(EpubImport::from_file(path, request_id)?),
            "mobi" | "azw" => return Self::from_mobi_file(path, request_id),
            "pdf" => {
                return Err(PrepareError::TextImport(
                    "PDF 请使用教材导入中的 PDF 路径或文件选择。",
                ));
            }
            "azw3" => {
                return Err(PrepareError::TextImport(
                    "不支持 KF8/AZW3，请使用未加密的 EPUB。",
                ));
            }
            s if TextImport::is_text_extension(s) => {
                Source::Text(TextImport::from_file(path, request_id)?)
            }
            _ => {
                return Err(PrepareError::TextImport(
                    "不支持此文档格式，请选择 TXT、Markdown、EPUB、MOBI 或 AZW。",
                ));
            }
        }))
    }

    pub fn from_mobi_file(path: &Path, request_id: String) -> Result<Self> {
        let filename = file::filename(path)?.trim_start();
        let Some((title, ext)) = filename.rsplit_once('.') else {
            return Err(PrepareError::TextImport("请选择 MOBI 或 AZW 文件。"));
        };
        if title.trim().is_empty()
            || !Self::MOBI_EXTENSIONS
                .iter()
                .any(|x| x.eq_ignore_ascii_case(ext))
        {
            return Err(PrepareError::TextImport(
                "请选择名称非空的 MOBI 或 AZW 文件。",
            ));
        }
        let body = mobi::read(path)?;
        validate_text(&body)?;
        Ok(Self(Source::Extracted {
            filename: filename.into(),
            title: title.trim().to_owned(),
            body,
            request_id,
            publisher: MOBI,
        }))
    }

    pub fn from_web(host: &str, raw: &str, plain: bool, request_id: String) -> Result<Self> {
        if raw.len() > 5 * 1024 * 1024 {
            return Err(PrepareError::TextImport("网页超过 5 MB。"));
        }
        // Match the desktop receipt before writing "网页-{host}" (256 UTF-16 units).
        if host.is_empty()
            || host.len() > 253
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
        {
            return Err(PrepareError::TextImport("网页主机名无效。"));
        }
        let (title, text) = if plain {
            (String::new(), raw.to_owned())
        } else {
            article(raw)?
        };
        let title = if title.is_empty() {
            host.to_owned()
        } else {
            title
        };
        if title.encode_utf16().count() > 512 || title.chars().any(char::is_control) {
            return Err(PrepareError::TextImport("网页标题过长或无效。"));
        }
        Ok(Self(Source::Extracted {
            filename: format!("网页-{host}"),
            title,
            body: excerpt(&text)?,
            request_id,
            publisher: WEB,
        }))
    }
}

impl Catalog {
    pub fn import_document(
        &self,
        path: &Path,
        user: &str,
        input: DocumentImport,
        ms: i64,
    ) -> Result<Value> {
        match input.0 {
            Source::Text(text) => self.import_text(path, user, text, ms),
            Source::Epub(book) => self.import_epub(path, user, book, ms),
            Source::Extracted {
                request_id,
                filename,
                title,
                body,
                publisher,
            } => {
                let text = format!("# {title}\n\n{body}");
                self.save_material(
                    path,
                    user,
                    Material {
                        request_id: &request_id,
                        filename: &filename,
                        title: &title,
                        text: &text,
                        chapters: Some(std::slice::from_ref(&body)),
                        publisher,
                    },
                    ms,
                )
            }
        }
    }
}
