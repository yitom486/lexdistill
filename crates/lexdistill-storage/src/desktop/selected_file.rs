//! Bounded read of a user-selected regular file. Reject links and concurrent edits.
use super::catalog::PrepareError;
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
    path::Path,
};

const READ_ERROR: &str = "无法读取文件，请检查权限或重新选择。";
const NOT_FILE: &str = "请选择本机普通文件，不能使用目录或符号链接。";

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

pub fn read_file(
    path: &Path,
    limit: usize,
    too_large: &'static str,
) -> Result<Vec<u8>, PrepareError> {
    with_file(path, limit, too_large, |file, len| {
        let mut bytes = Vec::with_capacity(len);
        file.take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| PrepareError::TextImport(READ_ERROR))?;
        if bytes.len() > limit {
            return Err(PrepareError::TextImport(too_large));
        }
        Ok(bytes)
    })
}

/// Stream a selected file with the same checks as an in-memory import.
/// The reader must consume the complete file and bound its own output.
pub fn with_file<T>(
    path: &Path,
    limit: usize,
    too_large: &'static str,
    read: impl FnOnce(&File, usize) -> Result<T, PrepareError>,
) -> Result<T, PrepareError> {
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
    let result = read(&file, before.len() as usize)?;
    let after = file.metadata().map_err(unreadable)?;
    if (&file).stream_position().map_err(unreadable)? != before.len()
        || after.len() != before.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err(PrepareError::TextImport("读取时文件已变化，请重新选择。"));
    }
    Ok(result)
}
