//! Hold the file selected by the learner, never reopen its path after consent.
use lexdistill_storage::desktop::{cards::Language, textbooks::DocumentImport};
use std::path::Path;
use tokio::sync::watch;

pub struct Source {
    pub filename: String,
    bytes: Vec<u8>,
}

impl Source {
    pub fn read(path: &Path) -> Result<Self, String> {
        let (filename, bytes) = DocumentImport::scan_source(path).map_err(|e| e.to_string())?;
        Ok(Self { filename, bytes })
    }
    pub fn select(&self, lang: Language, first: u32, last: u32) -> Result<Selection, String> {
        if first == 0 || last < first || last > 10000 || last - first >= 4 {
            return Err("请选择第 1 至 10000 页内连续的 1 至 4 页。".into());
        }
        Ok(Selection {
            filename: self.filename.clone(),
            lang,
            first,
            last,
            id: crate::workspace::new_id(),
        })
    }
    pub fn recognize(
        self,
        selection: &Selection,
        cancel: watch::Receiver<bool>,
    ) -> Result<Vec<String>, String> {
        crate::on_worker(async move {
            let range = (selection.first, selection.last);
            let images =
                lexdistill_runtime::pdf_worker::parse(&self.bytes, Some(range), cancel.clone())
                    .await
                    .map_err(|e| e.error().to_string())?;
            drop(self.bytes);
            if *cancel.borrow() {
                return Err("已取消识别。".into());
            }
            let (command, _dir) = lexdistill_runtime::tutor::agent_command()?;
            lexdistill_agent::tutor::transcribe(
                command,
                None,
                None,
                selection.first,
                images,
                cancel,
            )
            .await
            .map_err(str::to_owned)
        })
    }
}

#[derive(Clone)]
pub struct Selection {
    pub filename: String,
    pub first: u32,
    pub last: u32,
    pub id: String,
    lang: Language,
}
impl Selection {
    pub fn save(self, path: &Path, lang: Language, pages: Vec<String>) -> Result<String, String> {
        if self.lang != lang {
            return Err("请切回原语种核对扫描结果。".into());
        }
        let book =
            DocumentImport::reviewed_scan(&self.filename, self.id, self.first, self.last, pages)
                .map_err(|e| e.to_string())?;
        super::receipt(lexdistill_runtime::imports::document(path, book)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn review_only_saves_complete_pages_for_the_original_profile() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("scan.db");
        let lang = Language::En;
        crate::profile::load(&db, Some(lang)).unwrap();
        let count = || crate::books::shelf(&db, lang).unwrap().rows.len();
        let before = count();
        let source = Source {
            filename: "Practice.PDF".into(),
            bytes: vec![],
        };
        for (a, b) in [(0, 1), (3, 2), (3, 7), (9999, 10001)] {
            assert!(source.select(lang, a, b).is_err());
        }
        let selected = source.select(lang, 7, 8).unwrap();
        let pages = vec![
            "We read a book in school today.".to_string(),
            "We learned many new words together.".to_string(),
        ];
        assert!(
            selected
                .clone()
                .save(&db, lang, vec![pages[0].clone()])
                .is_err()
        );
        assert!(
            selected
                .clone()
                .save(&db, lang, vec![pages[0].clone(), String::new()])
                .is_err()
        );
        assert!(
            selected
                .clone()
                .save(&db, Language::Ja, pages.clone())
                .is_err()
        );
        assert_eq!(count(), before);
        for _ in 0..2 {
            selected.clone().save(&db, lang, pages.clone()).unwrap();
        }
        assert_eq!(count(), before + 1);
    }
}
