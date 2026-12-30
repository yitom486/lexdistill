//! Text-layer-only import. The desktop runs the parser in a bounded child process.
use super::{DocumentImport, MAX_TEXT_BYTES, PrepareError, validate_text};
use lopdf::{Document, LoadOptions};
use serde::{Deserialize, Serialize};

const MAX_PAGES: usize = 64;
#[derive(Debug, Serialize, Deserialize)]
pub enum PdfFailure {
    Invalid,
    Encrypted,
    Pages,
    Range,
    Unreadable,
    Large,
    Timeout,
    Worker,
}
impl PdfFailure {
    pub fn error(self) -> PrepareError {
        PrepareError::TextImport(match self {
            Self::Invalid => "PDF 结构不完整或无法解析，未导入。",
            Self::Encrypted => "请使用未加密的 PDF。",
            Self::Pages => "请选择 1 至 64 页的文字 PDF，较长的文档请先拆分。",
            Self::Range => "请核对 PDF 实际页码，每次可识别连续 1 至 4 页。",
            Self::Unreadable => "部分页面没有可用文字或编码异常，未导入。扫描件请先识别文字。",
            Self::Large => "PDF 正文过大，请拆分后导入。",
            Self::Timeout => "提取 PDF 文字超时，已停止。请拆分后再试。",
            Self::Worker => "PDF 提取进程异常，未导入。",
        })
    }
}
impl DocumentImport {
    pub const PDF_LIMIT: usize = 32 * 1024 * 1024;
    pub fn extract_pdf(bytes: &[u8]) -> Result<Vec<String>, PdfFailure> {
        let (doc, count) = Self::checked_pdf(bytes)?;
        if count > MAX_PAGES {
            return Err(PdfFailure::Pages);
        }
        let mut total = 0;
        (1..=count as u32)
            .map(|n| {
                let text = doc
                    .extract_text_with_limit(&[n], 4 * 1024 * 1024)
                    .map_err(|_| PdfFailure::Unreadable)?;
                total += text.len();
                if total > MAX_TEXT_BYTES {
                    return Err(PdfFailure::Large);
                }
                Ok(text)
            })
            .collect()
    }

    pub fn scan_page_count(bytes: &[u8]) -> Result<usize, PdfFailure> {
        Self::checked_pdf(bytes).map(|(_, count)| count)
    }

    fn checked_pdf(bytes: &[u8]) -> Result<(Document, usize), PdfFailure> {
        if bytes.len() > Self::PDF_LIMIT || !bytes.starts_with(b"%PDF-") {
            return Err(PdfFailure::Invalid);
        }
        let doc = Document::load_mem_with_options(
            bytes,
            LoadOptions {
                strict: true,
                max_decompressed_size: Some(8 * 1024 * 1024),
                ..Default::default()
            },
        )
        .map_err(|_| PdfFailure::Invalid)?;
        if doc.is_encrypted() || doc.trailer.has(b"Encrypt") {
            return Err(PdfFailure::Encrypted);
        }
        let count = doc.page_iter().take(10001).count();
        if !(1..=10000).contains(&count) {
            return Err(PdfFailure::Invalid);
        }
        let declared = doc
            .catalog()
            .and_then(|c| c.get(b"Pages"))
            .and_then(|v| v.as_reference())
            .and_then(|id| doc.get_dictionary(id))
            .and_then(|p| p.get(b"Count"))
            .and_then(|v| v.as_i64())
            .map_err(|_| PdfFailure::Invalid)?;
        if declared != count as i64 {
            return Err(PdfFailure::Invalid);
        }
        Ok((doc, count))
    }
}

pub(super) fn validate(pages: Vec<String>, first: u32) -> Result<Vec<String>, PdfFailure> {
    if !(1..=MAX_PAGES).contains(&pages.len()) {
        return Err(PdfFailure::Pages);
    }
    let mut units = 0;
    let mut bytes = 0;
    pages
        .into_iter()
        .enumerate()
        .map(|(i, page)| {
            let page = validate_text(&page)
                .map_err(|_| PdfFailure::Unreadable)?
                .trim();
            if !page.chars().any(char::is_alphabetic)
                || page.contains('\u{fffd}')
                || page.chars().any(|c| c.is_control() && !c.is_whitespace())
            {
                return Err(PdfFailure::Unreadable);
            }
            units += page.encode_utf16().count();
            bytes += page.len();
            if units > 2_000_000 || bytes > MAX_TEXT_BYTES {
                return Err(PdfFailure::Large);
            }
            Ok(format!("第 {} 页\n{}", i as u32 + first, page))
        })
        .collect()
}
