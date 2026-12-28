//! Inspect the directory first. Inflate only metadata and reading-order text in memory.
use super::{Result, invalid};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
};
use zip::{CompressionMethod, ZipArchive};

const MIB: u64 = 1024 * 1024;
const INVALID: &str = "EPUB 压缩包损坏或格式不支持。";
const LIMIT: &str = "EPUB 解压超过限制，请拆分后再导入。";
const PATH: &str = "EPUB 内部路径无效或重复。";

pub(super) struct Archive {
    zip: ZipArchive<Cursor<Vec<u8>>>,
    names: HashMap<String, usize>,
    remaining: u64,
}

impl Archive {
    pub fn new(bytes: Vec<u8>) -> Result<Self> {
        let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid(INVALID))?;
        if zip.len() > 10_000 {
            return Err(invalid(LIMIT));
        }
        let mut names = HashMap::new();
        let mut total = 512 * MIB;
        let mut ranges = Vec::with_capacity(zip.len());
        let end = zip.central_directory_start();
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i).map_err(|_| invalid(INVALID))?;
            if f.encrypted() {
                return Err(invalid("不支持加密的 EPUB，请选择未加密的电子书。"));
            }
            if !matches!(
                f.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            ) {
                return Err(invalid(INVALID));
            }
            if f.size() > 150 * MIB || f.compressed_size() > 100 * MIB {
                return Err(invalid(LIMIT));
            }
            total = total.checked_sub(f.size()).ok_or_else(|| invalid(LIMIT))?;
            let start = f.data_start();
            let stop = start
                .checked_add(f.compressed_size())
                .filter(|n| *n <= end)
                .ok_or_else(|| invalid(INVALID))?;
            if start < stop {
                ranges.push((start, stop));
            }
            let name = f.name().replace('\\', "/");
            if f.is_symlink()
                || f.enclosed_name().is_none()
                || name.len() > 2048
                || name.contains(':')
                || name.chars().any(char::is_control)
                || name
                    .trim_end_matches('/')
                    .split('/')
                    .any(|p| matches!(p, "" | "." | ".."))
                || names.insert(name.clone(), i).is_some()
            {
                return Err(invalid(PATH));
            }
            if name.eq_ignore_ascii_case("META-INF/encryption.xml") {
                return Err(invalid("不支持加密的 EPUB，请选择未加密的电子书。"));
            }
        }
        ranges.sort_unstable();
        if ranges.windows(2).any(|r| r[0].1 > r[1].0) {
            return Err(invalid(INVALID));
        }
        Ok(Self {
            zip,
            names,
            remaining: 32 * MIB,
        })
    }

    pub fn contains(&self, name: &str) -> bool {
        self.names.contains_key(name)
    }

    pub fn read(&mut self, name: &str) -> Result<String> {
        let &i = self
            .names
            .get(name)
            .ok_or_else(|| invalid("EPUB 元数据或章节文件缺失。"))?;
        let f = self.zip.by_index(i).map_err(|_| invalid(INVALID))?;
        let size = f.size();
        if size > 8 * MIB {
            return Err(invalid(LIMIT));
        }
        self.remaining = self
            .remaining
            .checked_sub(size)
            .ok_or_else(|| invalid(LIMIT))?;
        let mut bytes = Vec::new();
        f.take(size + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| invalid(INVALID))?;
        if bytes.len() as u64 != size {
            return Err(invalid(INVALID));
        }
        let xml = String::from_utf8(bytes).map_err(|_| invalid("请选择 UTF-8 编码的 EPUB。"))?;
        Ok(xml.replace("&nbsp;", " "))
    }
}

// Resolve only archive-internal references. Decode before checking each path component.
pub(super) fn resolve(base: &str, href: &str) -> Result<String> {
    let raw = href.split(['#', '?']).next().unwrap_or_default();
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map_err(|_| invalid(PATH))?;
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.contains([':', '\\'])
        || decoded.chars().any(char::is_control)
        || decoded.len() > 2048
    {
        return Err(invalid(PATH));
    }
    let mut parts: Vec<_> = base
        .rsplit_once('/')
        .map(|(dir, _)| dir.split('/').collect())
        .unwrap_or_default();
    for p in decoded.split('/') {
        match p {
            "." => {}
            ".." => {
                parts.pop().ok_or_else(|| invalid(PATH))?;
            }
            "" => return Err(invalid(PATH)),
            _ => parts.push(p),
        }
    }
    let name = parts.join("/");
    if name.is_empty() || name.len() > 2048 {
        return Err(invalid(PATH));
    }
    Ok(name)
}
