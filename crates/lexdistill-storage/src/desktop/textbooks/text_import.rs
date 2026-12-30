//! Local text import. Keep the document, searchable summary paragraphs and
//! completed import record together. Existing material is never overwritten.
#[cfg(feature = "epub")]
mod epub;
#[cfg(feature = "epub")]
pub use epub::EpubImport;
#[cfg(feature = "documents")]
mod document;
#[cfg(feature = "documents")]
mod mobi;
#[cfg(feature = "documents")]
pub use document::DocumentImport;
#[cfg(feature = "documents")]
mod pdf;
#[cfg(feature = "documents")]
pub use pdf::PdfFailure;
mod file;
mod parser;
use super::{Catalog, Error, PrepareError, timestamp};
use crate::desktop::{changed, evidence::hash};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::LazyLock};

const PDF_TEXT: &str = "PDF文字导入（自有资料）";
const PDF_SCAN: &str = "PDF图文校对（自有资料）";
const MOBI: &str = "MOBI导入（自有资料）";
const WEB: &str = "网页导入（自有学习）";
const TEXT: &str = "文本导入（自有资料）";
const EPUB: &str = "EPUB导入（自有资料）";

pub(super) fn kind(publisher: &str) -> Option<&'static str> {
    match publisher {
        TEXT => Some("text"),
        EPUB => Some("epub"),
        MOBI => Some("mobi"),
        PDF_TEXT => Some("pdftext"),
        PDF_SCAN => Some("pdfscan"),
        WEB => Some("url"),
        _ => None,
    }
}

struct Material<'a> {
    request_id: &'a str,
    title: &'a str,
    filename: &'a str,
    text: &'a str,
    chapters: Option<&'a [String]>,
    publisher: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextImport {
    text: String,
    filename: Option<String>,
    request_id: String,
}

const MAX_TEXT_BYTES: usize = 5 * 1024 * 1024;

fn validate_text(text: &str) -> Result<&str, PrepareError> {
    if text.len() > MAX_TEXT_BYTES || text.encode_utf16().count() > 2_000_000 {
        return Err(PrepareError::TextImport(
            "文本超过 5 MB 或 200 万字符，请分批导入。",
        ));
    }
    let text = text.trim_start_matches('\u{feff}');
    if text
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .is_empty()
        || text.contains('\0')
    {
        return Err(PrepareError::TextImport("正文不能为空或包含空字符。"));
    }
    Ok(text)
}

// JavaScript offsets count UTF-16 code units. Never split a surrogate pair.
pub(super) fn prefix(text: &str, limit: usize) -> &str {
    let mut units = 0;
    for (i, c) in text.char_indices() {
        units += c.len_utf16();
        if units > limit {
            return &text[..i];
        }
    }
    text
}
fn paragraphs(content: &str) -> impl Iterator<Item = (&str, i64, i64)> {
    static GAP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r?\n[ \t]*\r?\n").unwrap());
    let mut offset = 0;
    let mut cursor = 0;
    GAP.find_iter(content)
        .map(|m| (m.start(), m.end()))
        .chain([(content.len(), content.len())])
        .filter_map(move |(end, next)| {
            let raw = &content[cursor..end];
            let start = offset
                + raw[..raw.len() - raw.trim_start().len()]
                    .encode_utf16()
                    .count() as i64;
            offset += content[cursor..next].encode_utf16().count() as i64;
            cursor = next;
            let t = raw.trim();
            (!t.is_empty()).then(|| (t, start, start + t.encode_utf16().count() as i64))
        })
}

pub(super) fn record(
    db: &Connection,
    user: &str,
    id: &str,
    kind: &str,
) -> Result<Option<Value>, Error> {
    Ok(db.query_row("SELECT id,filename,lessons,created_at FROM document_imports WHERE user_id=? AND document_id=?
        AND source_kind=? AND status='done' AND error IS NULL ORDER BY created_at DESC LIMIT 1",
        params![user,id,kind],|row|Ok(json!({"kind":kind,"taskId":row.get::<_,String>(0)?,"filename":row.get::<_,String>(1)?,
            "lessons":row.get::<_,i64>(2)?,"createdAt":row.get::<_,String>(3)?}))).optional()?)
}

fn save_segments(
    db: &Connection,
    doc: &str,
    content: &str,
    now: &str,
    replay: bool,
) -> Result<(), Error> {
    let mut count = 0i64;
    for (text, start, end) in paragraphs(content) {
        let hash = format!("{:x}", Sha256::digest(format!("v1|{doc}||{count}|{text}")));
        if replay {
            let mut check = db.prepare_cached(
                "SELECT 1 FROM content_segments WHERE document_id=? AND lesson_id='' AND ord=?
                 AND kind='paragraph' AND text=? AND start_offset=? AND end_offset=? AND hash=?",
            )?;
            if !check.exists(params![doc, count, text, start, end, hash])? {
                return Err(Error::Stale);
            }
        } else {
            let mut insert = db.prepare_cached(
                "INSERT INTO content_segments(id,document_id,lesson_id,ord,kind,text,start_offset,end_offset,hash,created_at)
                 VALUES(?,?,'',?,'paragraph',?,?,?,?,?)",
            )?;
            changed(insert.execute(params![
                format!("seg_{hash}"),
                doc,
                count,
                text,
                start,
                end,
                hash,
                now
            ])?)?;
        }
        count += 1;
    }
    let saved: i64 = db.query_row(
        "SELECT count(*) FROM content_segments WHERE document_id=? AND lesson_id=''",
        [doc],
        |row| row.get(0),
    )?;
    if saved != count {
        return Err(Error::Stale);
    }
    Ok(())
}

impl Catalog {
    pub fn import_text(
        &self,
        path: &Path,
        user: &str,
        input: TextImport,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let TextImport {
            text,
            filename,
            request_id,
        } = input;
        let text = validate_text(&text)?;
        let filename = filename.as_deref().unwrap_or("未命名.txt").trim();
        let title = filename
            .rsplit_once('.')
            .filter(|(_, ext)| TextImport::is_text_extension(ext))
            .map_or(filename, |(t, _)| t.trim());
        let title = if title.is_empty() {
            "未命名文本"
        } else {
            title
        };
        self.save_material(
            path,
            user,
            Material {
                title,
                filename,
                text,
                request_id: &request_id,
                chapters: None,
                publisher: TEXT,
            },
            ms,
        )
    }

    fn save_material(
        &self,
        path: &Path,
        user: &str,
        material: Material<'_>,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let Material {
            request_id,
            filename,
            title,
            text,
            chapters,
            publisher,
        } = material;
        self.evidence
            .validate("textbookRequestId", &json!(request_id))?;
        if filename.is_empty()
            || filename.contains(['/', '\\'])
            || filename.chars().any(char::is_control)
            || filename.encode_utf16().count() > 256
        {
            return Err(PrepareError::TextImport(
                "请输入不含路径的教材名称，最多 256 个字符。",
            ));
        }
        let digest = match chapters {
            Some(chapters) => hash((user, filename, title, chapters))?,
            None => hash((user, filename, text))?,
        };
        let kind = kind(publisher).ok_or(Error::Invalid)?;
        let doc = format!("doc_{kind}_{digest}");
        let ast = parser::parse(
            text,
            title,
            &format!("{kind}-{digest}"),
            publisher,
            chapters,
        )?;
        self.evidence.validate("legacyTextbook", &ast)?;
        let language = ast["language"]
            .as_str()
            .ok_or(Error::Invalid)?
            .to_ascii_lowercase();
        let lessons = ast["lessons"].as_array().ok_or(Error::Invalid)?.len() as i64;
        let ast = ast.to_string();
        let content = prefix(text, 2000);
        let now = timestamp(ms)?;
        let task = format!("import_{kind}_{request_id}");
        self.checked_write(path, user, |tx| {
            let mut conflict = tx.prepare(
                "SELECT 1 FROM document_imports WHERE id=? AND (user_id<>? OR document_id IS NOT ?)",
            )?;
            if conflict.exists(params![task, user, doc])? {
                return Err(Error::Stale);
            }
            let existing = tx.query_row(
                "SELECT user_id=? AND title=? AND source_kind='user_import' AND language=?
                 AND content=? AND ast_json IS ? AND source_publisher IS ? AND chapters_json IS NULL
                 FROM documents WHERE id=?",
                params![user, title, language, content, ast, publisher, doc], |r| r.get::<_, bool>(0),
            ).optional()?;
            let task_id = if let Some(matches) = existing {
                let saved = record(tx, user, &doc,kind)?.ok_or(Error::Stale)?;
                if !matches || saved["lessons"] != lessons || saved["filename"] != filename {
                    return Err(Error::Stale);
                }
                saved["taskId"].as_str().ok_or(Error::Stale)?.to_owned()
            } else {
                changed(tx.execute(
                    "INSERT INTO documents(id,user_id,title,language,source_kind,content,ast_json,source_publisher,created_at,updated_at)
                     VALUES(?1,?2,?3,?4,'user_import',?5,?6,?7,?8,?8)",
                    params![doc, user, title, language, content, ast, publisher, now],
                )?)?;
                changed(tx.execute(
                    "INSERT INTO document_imports(id,user_id,source_kind,filename,status,document_id,lessons,created_at,updated_at)
                     VALUES(?1,?2,?7,?3,'done',?4,?5,?6,?6)",
                    params![task, user, filename, doc, lessons, now,kind],
                )?)?;
                task
            };
            save_segments(tx, &doc, content, &now, existing.is_some())?;
            Ok(json!({
                "requestId":request_id, "taskId":task_id, "documentId":doc, "title":title,
                "language":language, "lessons":lessons, "filename":filename,
            }))
        }).map_err(|e| match e {
            PrepareError::Storage(Error::Stale) => PrepareError::TextImport("已有的教材或导入记录与本次文本不符，请重新核对。"),
            other => other,
        })
    }
}
