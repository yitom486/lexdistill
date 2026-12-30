//! Desktop Anki 2 packages. Untrusted collection databases never attach to the learning store.
mod analysis;
mod archive;
mod control;
pub use control::ImportControl;
mod export;
pub use export::{Export, Exported};
mod import;
mod media;
use super::{Catalog, FormatError};
use crate::desktop::{Error as StoreError, catalog::PrepareError};
pub use analysis::Analysis;
pub use import::{Import, Imported};
use std::io;

type Result<T> = std::result::Result<T, Error>;
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("已取消导入。")]
    Cancelled,
    #[error("请选择本机 .apkg 或 .zip 文件，大小不能超过 300 MiB。")]
    File,
    #[error("压缩包损坏或包含不安全的路径、加密或过大内容。")]
    Archive,
    #[error(
        "需要包含 collection.anki2 或 collection.anki21 的兼容格式。请在 Anki 导出时选择兼容旧版。"
    )]
    Unsupported,
    #[error("牌组数据不完整、内容过大或格式不受支持。")]
    Invalid,
    #[error("文件已变化，请重新分析并选择牌组。")]
    Changed,
    #[error("导入期间已删除关联卡片，请重试导入。")]
    CardsChanged,
    #[error("请选择有效的牌组和数量范围。")]
    Selection,
    #[error("请另选一个新的 .apkg 文件名，已有文件已保留。")]
    Destination,
    #[error("读写文件失败，请检查权限和磁盘空间。")]
    Io(#[from] io::Error),
    #[error("无法处理牌组数据库，请检查文件、存储空间或数据库是否繁忙。")]
    Sql(#[from] rusqlite::Error),
    #[error("不是可读取的 ZIP 压缩包。")]
    Zip(#[from] zip::result::ZipError),
    #[error("牌组元数据格式错误。")]
    Json(#[from] serde_json::Error),
    #[error("无法打开学习库，请检查权限和版本。")]
    Store(#[from] PrepareError),
    #[error("写入学习卡片失败，已取消导入。")]
    Card(#[from] StoreError),
    #[error(transparent)]
    Template(#[from] FormatError),
}
