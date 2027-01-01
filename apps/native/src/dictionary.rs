//! Download only from the packaged catalog. Selection and network transport
//! never have write access to the learner's database.
mod prepare;
use crate::study::project;
use lexdistill_runtime::{catalog, dictionary, now};
use lexdistill_storage::desktop::dictionary_packages::Edit;
pub use lexdistill_storage::desktop::dictionary_packages::chinese;
use lexdistill_storage::desktop::{
    cards::Language, catalog::PrepareError, dictionary_packages::Manifest, selected_file::read_file,
};
pub use prepare::{Preparation, Progress};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const MAX: usize = 32 * 1024 * 1024;
const LARGE: &str = "词典文件超过 32 MiB，请选择未解压的官方原包。";
const NETWORK: &str = "词典下载失败，请检查网络，或选择本机的官方原包。";
const FORMAT: &str = "词典文件损坏或语种不符，请选择对应的官方原包。";

struct Source {
    id: &'static str,
    digest: Option<&'static str>,
}

fn source(lang: Language) -> Source {
    match lang {
        Language::En => Source {
            id: "oewn-2025",
            digest: Some("9ca6d1dcb75f822fdd66617f7d9da48142ace38dd544d6ad5e2feca1674ad3fe"),
        },
        Language::Ko => Source {
            id: "kengdic-2021",
            digest: Some("d23236d5676f506514721e605534647ba4735a85bbb76b9e12d1ec067b8cfdb4"),
        },
        // JMdict_e is regenerated every day.
        Language::Ja => Source {
            id: "jmdict-e",
            digest: None,
        },
    }
}
fn manifest(lang: Language) -> Result<&'static Manifest, String> {
    catalog()?
        .dictionary_manifest(source(lang).id)
        .ok_or_else(|| "未找到当前语种的词典信息。".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub id: String,
    pub language: Language,
    pub provider: String,
    pub version: String,
    pub license_name: String,
    pub license_url: String,
    pub source_url: String,
    pub installed_at: Option<String>,
    pub entry_count: Option<u32>,
    pub enabled: Option<bool>,
    priority: Option<u16>,
    #[serde(skip)]
    pub chinese: chinese::State,
}

/// Always build the destination from the attribution site, never from a
/// dictionary-supplied URL. The word is a single escaped path component.
pub fn article(id: &str, word: &str) -> Option<reqwest::Url> {
    if !id.starts_with("zhwiktionary-") {
        return None;
    }
    let mut url = reqwest::Url::parse("https://zh.wiktionary.org/wiki").ok()?;
    url.path_segments_mut().ok()?.push(word);
    Some(url)
}

impl Package {
    /// The detail view retains the complete attribution stored on each entry.
    pub fn credit(&self, id: &str) -> Option<String> {
        if id.starts_with("zhwiktionary-") {
            return Some("中文维基词典  ·  CC BY-SA 4.0".into());
        }
        if id.split_once(':')?.0 != self.id {
            return None;
        }
        let title = match self.language {
            Language::En => "Open English WordNet",
            Language::Ja => "JMdict · EDRDG",
            Language::Ko => "Kengdic · Joe Speigle",
        };
        Some(format!("{title}  ·  {}", self.license_name))
    }

    pub fn filename(&self) -> &str {
        self.source_url.rsplit('/').next().unwrap_or_default()
    }
    pub fn toggle(&self) -> Option<Command> {
        Some(Command::Toggle(
            self.language,
            self.enabled?,
            self.priority?,
        ))
    }
}

pub fn status(db: &Path, lang: Language) -> Result<Package, String> {
    #[derive(Deserialize)]
    struct Report {
        packages: Vec<Package>,
    }
    let (packages, chinese) = catalog()?
        .native_dictionaries(db)
        .map_err(|_| "无法读取已安装词典。")?;
    let report: Report = project(packages)?;
    let mut package = report
        .packages
        .into_iter()
        .find(|p| p.id == source(lang).id && p.language == lang)
        .ok_or("词典清单与当前语种不符。")?;
    package.chinese = chinese;
    Ok(package)
}

fn install_error(e: PrepareError) -> &'static str {
    match e {
        PrepareError::Storage(lexdistill_storage::desktop::Error::Stale) => {
            "安装期间词典已变化，请刷新后重试。"
        }
        PrepareError::Storage(lexdistill_storage::desktop::Error::Invalid) => {
            "词典不完整或条数不足，原数据已保留。"
        }
        _ => "词典安装失败，请检查磁盘空间和学习库。",
    }
}

pub enum Input {
    File(PathBuf),
    Download(Vec<u8>),
}
pub enum Command {
    Install(Language, Option<String>, Input),
    Chinese(Language, [Option<String>; 3], Box<chinese::Pack>),
    ToggleChinese(Language, Edit),
    Toggle(Language, bool, u16),
}

impl Command {
    pub fn run(self, db: &Path, lang: Language) -> Result<String, String> {
        let library = catalog()?;
        match self {
            Self::Chinese(expected, previous, pack) if expected == lang => {
                let [en, ja, ko] = pack.counts();
                library
                    .install_chinese(db, lexdistill_runtime::OWNER, previous, *pack, now()?)
                    .map_err(install_error)?;
                Ok(format!(
                    "已安装中文释义，英语 {en} 条，日语 {ja} 条，韩语 {ko} 条。"
                ))
            }
            Self::ToggleChinese(expected, edit) if expected == lang => {
                library
                    .update_dictionary_source(db, edit)
                    .map_err(|_| "中文释义状态已变化或保存失败，请刷新后重试。")?;
                Ok("已更新当前语种的中文释义设置。".into())
            }
            Self::Toggle(expected, enabled, priority) if expected == lang => {
                let edit = project(serde_json::json!({"id":source(lang).id,
                    "expected":{"enabled":enabled,"priority":priority},"enabled":!enabled}))?;
                library
                    .update_dictionary_source(db, edit)
                    .map_err(|_| "词典状态已变化或保存失败，请刷新后重试。")?;
                Ok(if enabled {
                    "已停用词典，收藏和复习卡片已保留。"
                } else {
                    "已启用离线词典。"
                }
                .into())
            }
            Self::Install(expected, previous, input) if expected == lang => {
                let file = manifest(lang)?;
                let bytes = match input {
                    Input::File(path) => read_file(&path, MAX, LARGE).map_err(|e| match e {
                        PrepareError::TextImport(reason) if reason == LARGE => LARGE,
                        _ => "无法读取词典，请选择本机普通文件。",
                    })?,
                    Input::Download(bytes) => bytes,
                };
                let spec = source(lang);
                if bytes.is_empty() || bytes.len() > MAX {
                    return Err(FORMAT.into());
                }
                if let Some(digest) = spec.digest
                    && format!("{:x}", Sha256::digest(&bytes)) != digest
                {
                    return Err("词典文件与指定版本的校验值不符，请重新下载官方原包。".into());
                }
                let data = match file.parser() {
                    "oewn-xml" => dictionary::parse(library, &bytes, false),
                    "jmdict-xml" => dictionary::parse(library, &bytes, true),
                    "kengdic-tsv" => dictionary::korean(&bytes),
                    _ => return Err(FORMAT.into()),
                }
                .map_err(|_| FORMAT)?;
                let count = data.entries.len();
                drop(bytes);
                library
                    .install_dictionary_if_current(db, file, data, now()?, previous.as_deref())
                    .map_err(install_error)?;
                Ok(format!("已安装 {count} 条词典记录，提供英文释义。"))
            }
            _ => Err("语种已变化，请重新选择词典。".into()),
        }
    }
}
