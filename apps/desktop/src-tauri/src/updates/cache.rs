use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::{fs, io};

pub const LIMIT: usize = 512 * 1024 * 1024;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delta {
    pub from: String,
    pub size: usize,
    pub base_sha256: String,
    pub patch_sha256: String,
}

pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn package(dir: &Path, version: &str) -> PathBuf {
    dir.join(format!("package-{}.bin", hash(version.as_bytes())))
}

pub fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("读取更新缓存失败 {e}")),
    };
    let mut data = vec![];
    file.take((LIMIT + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() > LIMIT {
        return Err("更新缓存超过大小限制".into());
    }
    Ok(Some(data))
}

pub fn save(
    path: &Path,
    bytes: &[u8],
    verify: impl FnOnce(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    verify(bytes)?;
    let dir = path.parent().ok_or("更新缓存路径无效")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| format!("保存更新失败 {e}"))?;
    Ok(())
}

pub fn prune(dir: &Path, current: &Path, target: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let owned = entry
            .file_name()
            .to_str()
            .and_then(|n| n.strip_prefix("package-"))
            .and_then(|n| n.strip_suffix(".bin"))
            .is_some_and(|n| n.len() == 64 && n.bytes().all(|b| b.is_ascii_hexdigit()));
        if owned && path != current && path != target {
            if let Err(e) = fs::remove_file(path) {
                eprintln!("[updater] 清理旧缓存失败 {e}");
            }
        }
    }
}

impl Delta {
    pub fn applies(&self, current: &str, size: usize, base: &[u8]) -> bool {
        self.from == current
            && self.size > 0
            && self.size < size
            && size <= LIMIT
            && hash(base) == self.base_sha256
    }

    pub fn restore(
        &self,
        base: &[u8],
        patch: &[u8],
        size: usize,
        target_hash: &str,
    ) -> Result<Vec<u8>, String> {
        if !self.applies(&self.from, size, base)
            || patch.len() != self.size
            || hash(patch) != self.patch_sha256
        {
            return Err("增量包或基础包校验失败".into());
        }
        let mut decoder =
            zstd::stream::read::Decoder::with_ref_prefix(patch, base).map_err(|e| e.to_string())?;
        decoder.window_log_max(29).map_err(|e| e.to_string())?;
        let mut output = vec![];
        decoder
            .take((size + 1) as u64)
            .read_to_end(&mut output)
            .map_err(|e| e.to_string())?;
        if output.len() != size || hash(&output) != target_hash {
            return Err("还原后的安装包校验失败".into());
        }
        Ok(output)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejected_signature_cannot_replace_verified_package_or_touch_other_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let current = package(dir, "1");
        let target = package(dir, "2");
        let old = package(dir, "0");
        let other = dir.join("package-user.bin");
        for p in [&current, &target, &old, &other] {
            save(p, b"original", |_| Ok(())).unwrap();
        }
        assert!(save(&target, b"tampered", |_| Err("bad signature".into())).is_err());
        prune(dir, &current, &target);
        assert_eq!(read(&target).unwrap().unwrap(), b"original");
        assert!(current.exists() && other.exists() && !old.exists());
    }

    #[test]
    fn delta_requires_exact_base_and_bounded_verified_result() {
        let base: Vec<_> = (0u32..4096).flat_map(u32::to_le_bytes).collect();
        let mut target = base.clone();
        target[12] ^= 1;
        let mut encoder = zstd::stream::Encoder::with_ref_prefix(vec![], 3, &base).unwrap();
        encoder.write_all(&target).unwrap();
        let mut patch = encoder.finish().unwrap();
        let delta = Delta {
            from: "1".into(),
            size: patch.len(),
            base_sha256: hash(&base),
            patch_sha256: hash(&patch),
        };
        let size = target.len();
        let digest = hash(&target);
        assert!(delta.applies("1", size, &base));
        assert!(!delta.applies("0", size, &base));
        assert!(!delta.applies("1", patch.len(), &base));
        assert!(!delta.applies("1", LIMIT + 1, &base));
        assert_eq!(delta.restore(&base, &patch, size, &digest).unwrap(), target);
        assert!(delta.restore(&target, &patch, size, &digest).is_err());
        assert!(delta.restore(&base, &patch, size - 1, &digest).is_err());
        assert!(delta.restore(&base, &patch, size, "bad").is_err());
        patch[0] ^= 1;
        assert!(delta.restore(&base, &patch, size, &digest).is_err());
    }
}
