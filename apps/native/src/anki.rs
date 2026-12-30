//! Adapt desktop-owned file paths to the existing transactional Anki store.
pub mod connect;
pub mod formats;
use crate::study::project;
use lexdistill_runtime::{OWNER, catalog, now};
use lexdistill_storage::desktop::{card_formats::apkg, cards::Language};
use serde::Deserialize;
use serde_json::json;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    #[serde(skip)]
    source: PathBuf,
    digest: String,
    pub file_label: String,
    pub note_count: usize,
    pub media_file_count: usize,
    pub decks: Vec<Deck>,
}

#[derive(Deserialize)]
pub struct Deck {
    pub name: String,
    #[serde(rename = "noteCount")]
    pub notes: usize,
}

pub fn inspect(source: PathBuf) -> Result<Package, String> {
    let report = catalog()?
        .analyze_apkg(&source)
        .map_err(|e| e.to_string())?;
    let mut package: Package = project(report)?;
    if package.note_count == 0 || package.decks.is_empty() {
        return Err("所选牌组没有可导入的笔记。".into());
    }
    package.source = source;
    Ok(package)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    language: Language,
    user_id: String,
    truncated: bool,
}

impl Receipt {
    fn check(&self, lang: Language) -> Result<&'static str, String> {
        if self.user_id != OWNER || self.language != lang {
            return Err("牌组回执与当前档案不匹配，请刷新后核对。".into());
        }
        Ok(if self.truncated {
            "，已达数量上限，仍有内容未处理"
        } else {
            ""
        })
    }
}

impl Package {
    pub fn import(
        &self,
        db: &Path,
        lang: Language,
        selected: Option<String>,
        control: apkg::ImportControl,
    ) -> Result<String, String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Imported {
            #[serde(flatten)]
            scope: Receipt,
            created: usize,
            skipped_duplicate: usize,
            skipped_empty: usize,
            media_skipped: usize,
        }
        let decks: Vec<_> = self
            .decks
            .iter()
            .filter(|deck| selected.as_ref().is_none_or(|s| s == &deck.name))
            .map(|deck| &deck.name)
            .collect();
        let request = project(json!({"filePath":self.source,"digest":self.digest,
            "language":lang,"deckNames":decks,"maxNotes":5000}))?;
        let media = db.with_file_name("media");
        let receipt: Imported = project(
            catalog()?
                .import_apkg_controlled(db, OWNER, &media, request, now()?, &control)
                .map_err(|e| e.to_string())?,
        )?;
        let suffix = receipt.scope.check(lang)?;
        Ok(format!(
            "已导入 {} 张卡片，跳过重复 {} 条、空白 {} 条、媒体 {} 项{suffix}。",
            receipt.created,
            receipt.skipped_duplicate,
            receipt.skipped_empty,
            receipt.media_skipped
        ))
    }
}

pub fn export(db: &Path, lang: Language, mut path: PathBuf) -> Result<String, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Exported {
        #[serde(flatten)]
        scope: Receipt,
        note_count: usize,
        filename: String,
    }
    if path.extension().is_none() {
        path.set_extension("apkg");
    }
    let request = project(json!({"language":lang}))?;
    let result: Exported = project(
        catalog()?
            .export_apkg(db, OWNER, &path, request, now()?)
            .map_err(|e| e.to_string())?,
    )?;
    let suffix = result.scope.check(lang)?;
    Ok(format!(
        "已将 {} 条笔记导出到 {}{suffix}。",
        result.note_count, result.filename
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{profile, study};
    #[test]
    fn anki_transfer_is_scoped_idempotent_cancellable_and_content_bound() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("books.db");
        let package = dir.path().join("Study.apkg");
        let (source, target) = (Language::En, Language::Ja);
        for lang in [source, target] {
            profile::load(&db, Some(lang)).unwrap();
        }
        let origin = dir.path().join("source.db");
        profile::load(&origin, Some(source)).unwrap();
        crate::workspace::Write::AddCard(
            crate::workspace::new_id(),
            "bilingual-example".into(),
            "例句".into(),
        )
        .commit(&origin, source)
        .unwrap();
        export(&origin, source, package.clone()).unwrap();
        assert!(export(&db, source, package.clone()).is_err());
        let p = inspect(package.clone()).unwrap();
        let count = |lang| study::queue(&db, lang).unwrap().total;
        let en = count(source);
        let before = count(target);
        assert_eq!(p.note_count, en as usize + 1);
        let stop = apkg::ImportControl::default();
        assert!(stop.cancel());
        assert!(
            p.import(&db, target, None, stop)
                .unwrap_err()
                .contains("取消")
        );
        assert_eq!(count(target), before);
        let deck = Some(p.decks[0].name.clone());
        assert!(
            p.import(&db, target, Some("missing".into()), Default::default())
                .is_err()
        );
        let result = p.import(&db, target, deck, Default::default()).unwrap();
        // The store deduplicates by owner and front across languages. Only the new example is eligible.
        assert!(result.contains(&format!("跳过重复 {en} 条")));
        let after = count(target);
        assert_eq!(after, before + 1);
        p.import(&db, target, None, Default::default()).unwrap();
        assert_eq!(count(target), after);
        assert_eq!(count(source), en);
        std::fs::write(&package, b"new selection").unwrap();
        assert!(p.import(&db, target, None, Default::default()).is_err());
        assert_eq!(count(target), after);
    }
}
