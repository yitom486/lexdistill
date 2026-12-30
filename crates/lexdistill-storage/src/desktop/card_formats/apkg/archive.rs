use super::{Error, ImportControl, Result};
use rusqlite::{Connection, OpenFlags, limits::Limit};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::{Duration, Instant},
};
use zip::{CompressionMethod, ZipArchive};

pub(super) const MIB: u64 = 1024 * 1024;
pub(super) const MAX_ENTRY: u64 = 150 * MIB;

type Zip = ZipArchive<tempfile::SpooledTempFile>;
pub(super) struct Package {
    zip: Zip,
    pub control: ImportControl,
    pub digest: String,
    pub label: String,
    pub db: Connection,
    _file: tempfile::NamedTempFile,
    media: HashMap<String, usize>,
    pub media_count: usize,
}

fn transfer(
    mut source: impl Read,
    mut remaining: u64,
    control: &ImportControl,
    mut consume: impl FnMut(&[u8]) -> std::io::Result<()>,
) -> Result<()> {
    let mut buffer = vec![0; remaining.clamp(1, 64 * 1024) as usize];
    loop {
        control.check()?;
        // Read through EOF so that the ZIP reader checks the checksum.
        let n = match source.read(&mut buffer) {
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(Error::Archive),
        };
        if n == 0 {
            return if remaining == 0 {
                Ok(())
            } else {
                Err(Error::Archive)
            };
        }
        remaining = remaining.checked_sub(n as u64).ok_or(Error::Archive)?;
        consume(&buffer[..n])?;
    }
}

fn copy_entry(
    zip: &mut Zip,
    index: usize,
    limit: u64,
    control: &ImportControl,
    out: &mut impl Write,
) -> Result<()> {
    let raw = zip.by_index_raw(index)?;
    let size = raw.size();
    if size > limit {
        return Err(Error::Archive);
    }
    // The previous Gateway writer emitted stored entries with no checksum.
    if raw.compression() == CompressionMethod::Stored
        && raw.crc32() == 0
        && raw.compressed_size() == size
    {
        transfer(raw, size, control, |b| out.write_all(b))
    } else {
        drop(raw);
        transfer(zip.by_index(index)?, size, control, |b| out.write_all(b))
    }
}

fn read(zip: &mut Zip, index: usize, limit: u64, control: &ImportControl) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    copy_entry(zip, index, limit, control, &mut bytes)?;
    Ok(bytes)
}

impl Package {
    pub fn open(path: &Path, expected: Option<&str>, control: ImportControl) -> Result<Self> {
        let ext = path
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default();
        if !path.is_absolute()
            || !["apkg", "zip"].iter().any(|x| ext.eq_ignore_ascii_case(x))
            || !fs::symlink_metadata(path)?.is_file()
        {
            return Err(Error::File);
        }
        let file = File::open(path)?;
        let size = file.metadata()?.len();
        if !(1..=300 * MIB).contains(&size) {
            return Err(Error::File);
        }
        // Parse exactly the bytes hashed, even when the selected file changes on disk.
        let mut snapshot = tempfile::spooled_tempfile(4 * MIB as usize);
        let mut hash = Sha256::new();
        transfer(file, size, &control, |chunk| {
            hash.update(chunk);
            snapshot.write_all(chunk)
        })?;
        let digest = format!("{:x}", hash.finalize());
        if expected.is_some_and(|e| e != digest) {
            return Err(Error::Changed);
        }
        let mut zip = ZipArchive::new(snapshot)?;
        if zip.len() > 20000 {
            return Err(Error::Archive);
        }
        let mut entries = HashMap::new();
        let mut remaining = 512 * MIB;
        let mut collection = None;
        let mut collection21 = None;
        for i in 0..zip.len() {
            control.check()?;
            let file = zip.by_index_raw(i)?;
            let name = file.name().replace('\\', "/");
            if file.encrypted()
                || file.is_symlink()
                || file.enclosed_name().is_none()
                || name.starts_with('/')
                || name.contains(':')
                || name.split('/').any(|p| p == ".." || p == ".")
                || file.compressed_size() > MAX_ENTRY
                || file.size() > MAX_ENTRY
                || !matches!(
                    file.compression(),
                    CompressionMethod::Deflated | CompressionMethod::Stored
                )
            {
                return Err(Error::Archive);
            }
            remaining = remaining.checked_sub(file.size()).ok_or(Error::Archive)?;
            if file.is_dir() {
                continue;
            }
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".anki21b") {
                return Err(Error::Unsupported);
            }
            if lower.ends_with(".anki21")
                && (lower != "collection.anki21" || collection21.replace(i).is_some())
            {
                return Err(Error::Archive);
            }
            if lower.ends_with(".anki2") && collection.replace(i).is_some() {
                return Err(Error::Archive);
            }
            if entries.insert(name, i).is_some() {
                return Err(Error::Archive);
            }
        }
        let mut temp = tempfile::NamedTempFile::new()?;
        copy_entry(
            &mut zip,
            // Anki 2.1 compatibility exports include an upgrade notice in .anki2.
            // Never retry that placeholder if the actual collection is unreadable.
            collection21.or(collection).ok_or(Error::Unsupported)?,
            MAX_ENTRY,
            &control,
            &mut temp,
        )?;
        let mut db = Connection::open_with_flags(temp.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
        db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 8 * MIB as i32)?;
        let deadline = Instant::now() + Duration::from_secs(30);
        let stop = control.clone();
        db.progress_handler(
            10000,
            Some(move || stop.check().is_err() || Instant::now() >= deadline),
        )?;
        let tables:i64=db.query_row("SELECT count(*) FROM pragma_table_list WHERE schema='main' AND type='table' AND name IN ('col','notes','cards')",[],|r|r.get(0))?;
        if tables != 3 {
            return Err(Error::Invalid);
        }
        let mut media = HashMap::new();
        let mut names = HashSet::new();
        if let Some(&idx) = entries.get("media") {
            let raw = read(&mut zip, idx, 8 * MIB, &control)?;
            if !raw.is_empty() {
                let map: HashMap<String, String> = serde_json::from_slice(&raw)?;
                if map.len() > 20000 {
                    return Err(Error::Archive);
                }
                for (id, name) in map {
                    if id.is_empty()
                        || !id.bytes().all(|b| b.is_ascii_digit())
                        || name.len() > 1024
                        || !names.insert(name.clone())
                    {
                        return Err(Error::Archive);
                    }
                    if let Some(index) = entries.get(&id) {
                        media.insert(name, *index);
                    }
                }
            }
        }
        let label = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or(Error::File)?
            .to_owned();
        Ok(Self {
            zip,
            control,
            digest,
            label,
            db,
            _file: temp,
            media,
            media_count: names.len(),
        })
    }

    pub fn media(&mut self, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(&index) = self.media.get(name) else {
            return Ok(None);
        };
        if !(1..=20 * MIB).contains(&self.zip.by_index_raw(index)?.size()) {
            return Ok(None);
        }
        Ok(Some(read(&mut self.zip, index, 20 * MIB, &self.control)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_between_chunks_and_rejects_incorrect_sizes() {
        let control = ImportControl::default();
        let data = vec![42; 200_000];
        let mut copied = 0;
        let result = transfer(&data[..], data.len() as u64, &control, |chunk| {
            copied += chunk.len();
            assert!(control.cancel());
            Ok(())
        });
        assert!(matches!(result, Err(Error::Cancelled)));
        assert!((1..data.len()).contains(&copied));
        for size in [199_999, 200_001] {
            assert!(matches!(
                transfer(&data[..], size, &ImportControl::default(), |_| Ok(())),
                Err(Error::Archive)
            ));
        }
    }
}
