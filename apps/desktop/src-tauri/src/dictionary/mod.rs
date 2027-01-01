pub mod commands;
mod download;
#[cfg(test)]
mod tests;
use lexdistill_runtime::dictionary as xml;
mod yomitan;

use lexdistill_runtime::{catalog, now, OWNER};
use lexdistill_storage::desktop::{
    cards::Language,
    catalog::{Catalog, PrepareError},
    dictionary_packages::{
        install::{Content, Entry},
        Manifest, Package,
    },
};
use std::path::Path;

fn save(
    c: &Catalog,
    path: &Path,
    manifest: &Manifest,
    content: Content,
) -> Result<Package, String> {
    c.install_dictionary(path, manifest, content, now()?)
        .map_err(|err| {
            match err {
                PrepareError::Version => "学习库版本不匹配，请先打开完整模式。",
                PrepareError::Storage(lexdistill_storage::desktop::Error::Stale) => {
                    "已存在同名或编号冲突的词典，请核对标题和语种。"
                }
                PrepareError::Storage(lexdistill_storage::desktop::Error::Invalid) => {
                    "词典内容不完整或未达到最低条数，未替换原词典。"
                }
                _ => "未能保存词典，请检查学习库和磁盘空间。",
            }
            .to_owned()
        })
}

fn install_builtin(c: &Catalog, path: &Path, id: &str, bytes: &[u8]) -> Result<Package, String> {
    let manifest = c.dictionary_manifest(id).ok_or("未找到可安装的词典包。")?;
    let content = match manifest.parser() {
        "oewn-xml" => xml::parse(c, bytes, false),
        "jmdict-xml" => xml::parse(c, bytes, true),
        "kengdic-tsv" => xml::korean(bytes),
        "yomitan-zip" => yomitan::parse(c, bytes).map(|(_, _, data)| data),
        _ => return Err("不支持该词典格式。".into()),
    }
    .map_err(|_| "词典文件损坏或格式不符，未替换原词典。")?;
    if id == "kanjium-pitch"
        && (!content.entries.is_empty() || content.meta.values().any(|m| m.pitch.is_none()))
    {
        return Err("内置声调包应只包含读音声调记录，未替换原词典。".into());
    }
    save(c, path, manifest, content)
}

fn install_custom(
    c: &Catalog,
    path: &Path,
    language: Language,
    bytes: &[u8],
    origin: &str,
) -> Result<Package, String> {
    let (title, revision, content) = yomitan::parse(c, bytes)
        .map_err(|_| "无法解析词典，请检查是否为完整的 Yomitan bank v3 ZIP。")?;
    let manifest = Manifest::custom(language, &title, &revision, origin)
        .map_err(|_| "词典标题或版本无效。")?;
    save(c, path, &manifest, content)
}
