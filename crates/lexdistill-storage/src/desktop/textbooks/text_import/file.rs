//! Only called with a local path selected or explicitly confirmed in the host.
use super::{MAX_TEXT_BYTES, PrepareError, TextImport, validate_text};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};

const READ_ERROR: &str = "无法读取教材文件，请检查权限或重新选择。";
const NOT_FILE: &str = "请选择本机普通文件，不能使用目录或符号链接。";
const TOO_LARGE: &str = "文本文件超过 5 MB，请分批导入。";

#[cfg(unix)]
fn open(path: &Path) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open};
    // Don't follow a last-minute symlink or block if the selection becomes a pipe.
    let flags =
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY;
    Ok(File::from(open(path, flags, Mode::empty())?))
}

#[cfg(not(unix))]
fn open(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.read(true).open(path)
}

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

pub(super) fn read_file(
    path: &Path,
    limit: usize,
    too_large: &'static str,
) -> Result<Vec<u8>, PrepareError> {
    let unreadable = |_| PrepareError::TextImport(READ_ERROR);
    if !fs::symlink_metadata(path).map_err(unreadable)?.is_file() {
        return Err(PrepareError::TextImport(NOT_FILE));
    }
    let file = open(path).map_err(unreadable)?;
    let before = file.metadata().map_err(unreadable)?;
    if !before.is_file() {
        return Err(PrepareError::TextImport(NOT_FILE));
    }
    if before.len() > limit as u64 {
        return Err(PrepareError::TextImport(too_large));
    }
    let mut bytes = Vec::with_capacity(before.len() as usize);
    (&file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    if bytes.len() > limit {
        return Err(PrepareError::TextImport(too_large));
    }
    let after = file.metadata().map_err(unreadable)?;
    if bytes.len() as u64 != before.len()
        || after.len() != before.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err(PrepareError::TextImport("读取时文件已变化，请重新选择。"));
    }
    Ok(bytes)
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
