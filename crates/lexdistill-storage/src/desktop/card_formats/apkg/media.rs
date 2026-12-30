use super::{Error, ImportControl, Result, archive::Package};
use rusqlite::{OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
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

struct Asset {
    hash: String,
    mime: &'static str,
    ext: &'static str,
    size: u64,
    staged: Option<tempfile::TempPath>,
}

fn directory(root: &Path, hash: &str) -> Result<PathBuf> {
    let dir = root.join(&hash[..2]);
    for path in [root, &dir] {
        if !path.try_exists()? {
            fs::create_dir_all(path)?;
        }
        if !fs::symlink_metadata(path)?.is_dir() {
            return Err(Error::Invalid);
        }
    }
    Ok(dir)
}

impl Asset {
    fn stage(
        package: &mut Package,
        root: &Path,
        name: &str,
        sync: &mut dyn FnMut(File) -> Result<()>,
    ) -> Result<Option<Self>> {
        let Some(data) = package.media(name)? else {
            return Ok(None);
        };
        let Some((mime, ext)) = kind(name, &data) else {
            return Ok(None);
        };
        let hash = format!("{:x}", Sha256::digest(&data));
        let dir = directory(root, &hash)?;
        let staged = if dir.join(format!("{hash}.{ext}")).try_exists()? {
            None
        } else {
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(&data)?;
            let (file, path) = tmp.into_parts();
            sync(file)?;
            Some(path)
        };
        Ok(Some(Self {
            hash,
            mime,
            ext,
            size: data.len() as u64,
            staged,
        }))
    }

    fn verify(&self, path: &Path) -> Result<()> {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() || meta.len() != self.size {
            return Err(Error::Invalid);
        }
        let mut hash = Sha256::new();
        io::copy(&mut File::open(path)?.take(self.size + 1), &mut hash)?;
        if format!("{:x}", hash.finalize()) != self.hash {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Staged(HashMap<String, Option<Asset>>);

impl Staged {
    // Only handles for files being synced stay open. TempPath owns cleanup until publication.
    pub fn prepare<'a>(
        package: &mut Package,
        root: &Path,
        names: impl Iterator<Item = &'a String>,
    ) -> Result<Self> {
        let mut staged = Self::default();
        let mut names = names.peekable();
        let Some(first) = names.next() else {
            return Ok(staged);
        };
        if names.peek().is_none() {
            let asset = Asset::stage(package, root, first, &mut |file| Ok(file.sync_all()?))?;
            staged.0.insert(first.clone(), asset);
            return Ok(staged);
        }
        let control = package.control.clone();
        sync_files(&control, |sync| {
            for name in std::iter::once(first).chain(names) {
                control.check()?;
                if !staged.0.contains_key(name) {
                    let asset = Asset::stage(package, root, name, sync)?;
                    staged.0.insert(name.clone(), asset);
                }
            }
            Ok(())
        })?;
        Ok(staged)
    }
}

// Keep the amount of in-flight I/O bounded and join all workers before any rename.
fn sync_files(
    control: &ImportControl,
    prepare: impl FnOnce(&mut dyn FnMut(File) -> Result<()>) -> Result<()>,
) -> Result<()> {
    thread::scope(|scope| {
        let mut workers = Vec::new();
        let mut queues = Vec::new();
        for _ in 0..4 {
            let (send, recv) = mpsc::sync_channel::<File>(2);
            queues.push(send);
            workers.push(
                thread::Builder::new().spawn_scoped(scope, move || -> Result<()> {
                    for file in recv {
                        control.check()?;
                        file.sync_all()?;
                    }
                    Ok(())
                })?,
            );
        }
        let mut next = 0;
        let result = prepare(&mut |file| {
            queues[next]
                .send(file)
                .map_err(|_| io::Error::other("media sync stopped"))?;
            next = (next + 1) % queues.len();
            Ok(())
        });
        drop(queues);
        for worker in workers {
            worker
                .join()
                .map_err(|_| io::Error::other("media sync failed"))??;
        }
        result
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
        staged: &mut Staged,
        root: &Path,
        deck: &str,
        name: &str,
        now: &str,
    ) -> Result<bool> {
        if let Some(saved) = self.seen.get(name) {
            return Ok(*saved);
        }
        let Some(asset) = staged.0.remove(name).ok_or(Error::Invalid)? else {
            self.seen.insert(name.into(), false);
            return Ok(false);
        };
        let hash = &asset.hash;
        let rel = format!("{}/{}.{}", &hash[..2], hash, asset.ext);
        let existing: Option<String> = tx
            .prepare_cached("SELECT path FROM dictionary_media WHERE file_hash=?1 LIMIT 1")?
            .query_row([hash], |r| r.get(0))
            .optional()?;
        if existing.as_ref().is_some_and(|path| path != &rel) {
            return Err(Error::Invalid);
        }
        directory(root, hash)?;
        let path = root.join(&rel);
        if path.try_exists()? {
            asset.verify(&path)?;
        } else {
            let tmp = asset.staged.ok_or(Error::Invalid)?;
            tmp.persist_noclobber(&path).map_err(|e| e.error)?;
            self.created.push(path);
        }
        if existing.is_none() {
            let mut insert = tx.prepare_cached(
                "INSERT INTO dictionary_media(id,source_id,path,media_type,file_hash,file_size,created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7)",
            )?;
            let n = insert.execute(params![
                format!("media_{hash}"),
                format!("apkg:{deck}"),
                rel,
                asset.mime,
                hash,
                asset.size as i64,
                now
            ])?;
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
