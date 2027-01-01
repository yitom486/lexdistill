//! Only called with a local path selected or explicitly confirmed in the host.
use super::{MAX_TEXT_BYTES, PrepareError, TextImport, validate_text};
pub(super) use crate::desktop::selected_file::read_file;
use std::path::Path;

const NOT_FILE: &str = "请选择本机普通文件，不能使用目录或符号链接。";
const TOO_LARGE: &str = "文本文件超过 5 MB，请分批导入。";

pub(super) fn filename(path: &Path) -> Result<&str, PrepareError> {
    if !path.is_absolute() {
        return Err(PrepareError::TextImport(NOT_FILE));
    }
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(PrepareError::TextImport(
            "请将文件改为有效的 UTF-8 文件名。",
        ))?;
    Ok(filename)
}

impl TextImport {
    pub const EXTENSIONS: &'static [&'static str] = &["txt", "md", "markdown"];

    pub fn from_file(path: &Path, request_id: String) -> Result<Self, PrepareError> {
        let filename = filename(path)?;
        if !Path::new(filename.trim_start())
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(Self::is_text_extension)
        {
            return Err(PrepareError::TextImport(
                "请选择名称非空的 TXT 或 Markdown（.md、.markdown）文件。",
            ));
        }
        let text =
            String::from_utf8(read_file(path, MAX_TEXT_BYTES, TOO_LARGE)?).map_err(|_| {
                PrepareError::TextImport("无法按 UTF-8 读取文本，请转换为 UTF-8 后重新选择。")
            })?;
        validate_text(&text)?;
        Ok(Self {
            text,
            filename: Some(filename.to_owned()),
            request_id,
        })
    }

    pub(super) fn is_text_extension(ext: &str) -> bool {
        Self::EXTENSIONS.iter().any(|x| ext.eq_ignore_ascii_case(x))
    }
}
