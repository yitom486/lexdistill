//! One download contains all three languages. An update must replace all
//! three together and must not undo a concurrent change of enabled state.
mod extract;
use super::{
    Catalog, Edit, Error, INSTALLATION, Installation, Language, Manifest, PrepareError, install,
};
use crate::desktop::timestamp;
pub use extract::{MAX_FILE, Pack};
use rusqlite::Transaction;
use std::path::Path;
pub const URL: &str = "https://kaikki.org/zhwiktionary/raw-wiktextract-data.jsonl.gz";
pub const LICENSE: &str = "https://creativecommons.org/licenses/by-sa/4.0/";
const LANGS: [Language; 3] = [Language::En, Language::Ja, Language::Ko];

fn id(lang: Language) -> String {
    format!("zhwiktionary-{}", lang.code())
}

fn manifest(lang: Language, version: &str) -> Manifest {
    Manifest {
        id: id(lang),
        language: lang,
        provider: "中文维基词典".into(),
        version: version.into(),
        source_url: URL.into(),
        license_name: "CC BY-SA 4.0".into(),
        license_url: LICENSE.into(),
        attribution: "维基词典贡献者 · Kaikki / Wiktextract 提取，已筛选、合并和节选。https://zh.wiktionary.org".into(),
        description: "英语、日语与韩语的中文释义".into(),
        parser: "zhwiktionary".into(),
        // Floors apply after removing cross-references and merging duplicate glosses.
        min_entry_count: match lang {
            Language::En => 70_000,
            Language::Ja => 80_000,
            Language::Ko => 10_000,
        },
        installer_ready: true,
    }
}

#[derive(Default)]
pub struct State([Option<Installation>; 3]);
impl State {
    fn read(tx: &Transaction<'_>) -> Result<Self, Error> {
        let mut query = tx.prepare(INSTALLATION)?;
        let mut state = Self::default();
        for (value, lang) in state.0.iter_mut().zip(LANGS) {
            *value = Installation::read(&mut query, &id(lang))?;
        }
        Ok(state)
    }

    fn get(&self, lang: Language) -> Option<&Installation> {
        self.0
            .iter()
            .zip(LANGS)
            .find(|(_, l)| *l == lang)?
            .0
            .as_ref()
    }
    pub fn status(&self, lang: Language) -> Option<(u32, bool)> {
        self.get(lang).map(|i| (i.entry_count, i.config.enabled))
    }
    pub fn toggle(&self, lang: Language) -> Option<Edit> {
        let cfg = &self.get(lang)?.config;
        Some(Edit {
            id: id(lang),
            expected: super::Config {
                enabled: cfg.enabled,
                priority: cfg.priority,
            },
            enabled: Some(!cfg.enabled),
            priority: None,
        })
    }
    pub fn revisions(&self) -> [Option<String>; 3] {
        self.0
            .each_ref()
            .map(|i| i.as_ref().map(|s| s.installed_at.clone()))
    }
}

impl Catalog {
    pub fn native_dictionaries(
        &self,
        path: &Path,
    ) -> Result<(super::Packages, State), PrepareError> {
        self.checked_read(path, |tx| Ok((self.read_packages(tx)?, State::read(tx)?)))
    }

    pub fn install_chinese(
        &self,
        path: &Path,
        owner: &str,
        previous: [Option<String>; 3],
        pack: Pack,
        ms: i64,
    ) -> Result<(), PrepareError> {
        let now = timestamp(ms)?;
        let manifests = LANGS.map(|lang| manifest(lang, &now[..10]));
        let counts = pack.counts();
        for (n, m) in counts.into_iter().zip(&manifests) {
            if n < m.min_entry_count as usize {
                return Err(Error::Invalid.into());
            }
        }
        self.checked_write(path, owner, |tx| {
            if State::read(tx)?.revisions() != previous {
                return Err(Error::Stale);
            }
            for ((m, content), prior) in manifests.iter().zip(pack.0).zip(previous) {
                m.replace(tx, &content, &now, content.entries.len() as u32)?;
                if prior.is_none() {
                    tx.execute(
                        "UPDATE dictionary_sources SET priority=1 WHERE id=?1",
                        [&m.id],
                    )?;
                }
            }
            install::index_terms(tx)?;
            let after = State::read(tx)?;
            for (lang, count) in LANGS.into_iter().zip(counts) {
                if !after
                    .get(lang)
                    .is_some_and(|i| i.installed_at == now && i.entry_count as usize == count)
                {
                    return Err(Error::Invalid);
                }
            }
            Ok(())
        })
    }
}
