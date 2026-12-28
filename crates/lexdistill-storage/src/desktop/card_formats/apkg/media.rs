use super::{Error, Result, archive::Package};
use rusqlite::{OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

// Only content hashes and known extensions become filesystem paths.
fn kind(name: &str, data: &[u8]) -> Option<(&'static str, &'static str)> {
    let ext = if data.starts_with(b"ID3") {
        "mp3"
    } else if data.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else if data.starts_with(b"\x89PNG") {
        "png"
    } else if data.starts_with(b"GIF") {
        "gif"
    } else if data.starts_with(b"OggS") {
        "ogg"
    } else if data.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE") {
        "wav"
    } else {
        name.rsplit_once('.')?.1
    };
    Some(match ext.to_ascii_lowercase().as_str() {
        "mp3" => ("audio/mpeg", "mp3"),
        "wav" => ("audio/wav", "wav"),
        "ogg" | "oga" => ("audio/ogg", "ogg"),
        "m4a" => ("audio/mp4", "m4a"),
        "webm" => ("audio/webm", "webm"),
        "png" => ("image/png", "png"),
        "jpeg" | "jpg" => ("image/jpeg", "jpg"),
        "gif" => ("image/gif", "gif"),
        "webp" => ("image/webp", "webp"),
        "svg" => ("image/svg+xml", "svg"),
        _ => return None,
    })
}

#[derive(Default)]
pub(super) struct Media {
    created: Vec<PathBuf>,
    seen: HashMap<String, bool>,
}

impl Media {
    pub fn save(
        &mut self,
        tx: &Transaction<'_>,
        package: &mut Package,
        root: &Path,
        deck: &str,
        name: &str,
        now: &str,
    ) -> Result<bool> {
        if let Some(saved) = self.seen.get(name) {
            return Ok(*saved);
        }
        let Some(data) = package.media(name)? else {
            return Ok(false);
        };
        let Some((mime, ext)) = kind(name, &data) else {
            self.seen.insert(name.into(), false);
            return Ok(false);
        };
        let hash = format!("{:x}", Sha256::digest(&data));
        let rel = format!("{}/{}.{}", &hash[..2], hash, ext);
        let existing: Option<String> = tx
            .query_row(
                "SELECT path FROM dictionary_media WHERE file_hash=?1 LIMIT 1",
                [&hash],
                |r| r.get(0),
            )
            .optional()?;
        if existing.as_ref().is_some_and(|path| path != &rel) {
            return Err(Error::Invalid);
        }
        let dir = root.join(&hash[..2]);
        fs::create_dir_all(root)?;
        if !fs::symlink_metadata(root)?.is_dir() {
            return Err(Error::Invalid);
        }
        fs::create_dir_all(&dir)?;
        if !fs::symlink_metadata(&dir)?.is_dir() {
            return Err(Error::Invalid);
        }
        let path = root.join(&rel);
        if path.try_exists()? {
            let meta = fs::symlink_metadata(&path)?;
            if !meta.is_file() || meta.len() != data.len() as u64 || fs::read(&path)? != data {
                return Err(Error::Invalid);
            }
        } else {
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(&data)?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(&path).map_err(|e| e.error)?;
            self.created.push(path);
        }
        if existing.is_none() {
            let n=tx.execute("INSERT INTO dictionary_media(id,source_id,path,media_type,file_hash,file_size,created_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7)",params![format!("media_{hash}"),format!("apkg:{deck}"),rel,mime,hash,data.len() as i64,now])?;
            if n != 1 {
                return Err(Error::Invalid);
            }
        }
        self.seen.insert(name.into(), true);
        Ok(true)
    }
    pub fn commit(&mut self) {
        self.created.clear();
    }
}
impl Drop for Media {
    fn drop(&mut self) {
        for path in &self.created {
            if fs::remove_file(path).is_err() {
                eprintln!("APKG 导入回滚时无法删除新媒体文件。");
            }
        }
    }
}
