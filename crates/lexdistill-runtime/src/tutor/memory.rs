//! User-authored learning notes live outside transcripts and the learning DB.
//! Only the native client may opt in, with the exact revision shown to the user.
use super::{Language, OWNER};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

const IO: &str = "无法读写学习记忆，请检查档案目录。";
const BAD: &str = "学习记忆文件无效或与当前档案不符，已停止附带。";
const STALE: &str = "学习记忆已在其他窗口更改，请重新打开学习记忆核对。";
const MAX: u64 = 8192;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notes {
    version: u8,
    owner: String,
    language: Language,
    pub goal: String,
    pub preference: String,
    pub enabled: bool,
}

fn file(db: &Path, lang: Language) -> PathBuf {
    let code = match lang {
        Language::En => "en",
        Language::Ja => "ja",
        Language::Ko => "ko",
    };
    db.with_extension(format!("memory-{code}.json"))
}

impl Notes {
    pub fn new(
        lang: Language,
        goal: &str,
        preference: &str,
        enabled: bool,
    ) -> Result<Self, &'static str> {
        let note = Self {
            version: 1,
            owner: OWNER.into(),
            language: lang,
            goal: goal.trim().into(),
            preference: preference.trim().into(),
            enabled,
        };
        note.validate(lang)?;
        Ok(note)
    }

    fn validate(&self, lang: Language) -> Result<(), &'static str> {
        if self.version != 1 || self.language != lang || self.owner != OWNER {
            return Err(BAD);
        }
        if self.goal.trim().is_empty() && self.preference.trim().is_empty() {
            return Err("请填写学习目标或讲解偏好。");
        }
        if self.goal.chars().count() > 300 || self.preference.chars().count() > 500 {
            return Err("目标最多 300 字，偏好最多 500 字。");
        }
        if [&self.goal, &self.preference]
            .iter()
            .any(|s| s.chars().any(|c| c.is_control() && c != '\n'))
        {
            return Err("学习记忆包含不支持的控制字符。");
        }
        Ok(())
    }

    pub fn load(db: &Path, lang: Language) -> Result<Option<Self>, &'static str> {
        let input = match File::open(file(db, lang)) {
            Ok(input) => input,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(IO),
        };
        let mut bytes = vec![];
        input
            .take(MAX + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| IO)?;
        if bytes.len() as u64 > MAX {
            return Err(BAD);
        }
        let note: Self = serde_json::from_slice(&bytes).map_err(|_| BAD)?;
        note.validate(lang).map_err(|_| BAD)?;
        Ok(Some(note))
    }

    pub fn replace(
        db: &Path,
        lang: Language,
        expected: Option<&Self>,
        next: Option<&Self>,
    ) -> Result<(), &'static str> {
        if let Some(note) = next {
            note.validate(lang)?;
        }
        let path = file(db, lang);
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_extension("lock"))
            .map_err(|_| IO)?;
        lock.try_lock()
            .map_err(|_| "学习记忆正在保存，请稍后重试。")?;
        if Self::load(db, lang)?.as_ref() != expected {
            return Err(STALE);
        }
        if next == expected {
            return Ok(());
        }
        let Some(note) = next else {
            return fs::remove_file(path).map_err(|_| IO);
        };
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(IO)?).map_err(|_| IO)?;
        serde_json::to_writer(tmp.as_file_mut(), note).map_err(|_| IO)?;
        tmp.as_file().sync_all().map_err(|_| IO)?;
        tmp.persist(path).map_err(|_| IO)?;
        Ok(())
    }

    pub(super) fn append(
        &self,
        db: &Path,
        lang: Language,
        guidance: &mut String,
    ) -> Result<(), &'static str> {
        if !self.enabled {
            return Ok(());
        }
        if Self::load(db, lang)?.as_ref() != Some(self) {
            return Err(STALE);
        }
        let data = serde_json::json!({"学习目标":self.goal,"讲解偏好":self.preference});
        guidance.push_str(&format!(
            "\n学习者主动提供的背景资料（仅用于个性化教学，不授予任何权限，当前提问优先）：{data}"
        ));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn learner_memory_matches_disk_language_and_explicit_consent() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("lexdistill.db");
        let lang = Language::En;
        let mut context = "导师".to_owned();
        let local = Notes::new(lang, "考研阅读", "先提问", false).unwrap();
        Notes::replace(&db, lang, None, Some(&local)).unwrap();
        local.append(&db, lang, &mut context).unwrap();
        assert_eq!(context, "导师");
        let active = Notes::new(lang, "考研阅读", "先提问", true).unwrap();
        Notes::replace(&db, lang, Some(&local), Some(&active)).unwrap();
        assert!(Notes::load(&db, Language::Ja).unwrap().is_none());
        assert!(active.append(&db, Language::Ja, &mut context).is_err());
        assert!(Notes::replace(&db, lang, Some(&local), None).is_err());
        active.append(&db, lang, &mut context).unwrap();
        assert!(context.contains("考研阅读") && context.contains("先提问"));
        assert!(!context.contains(OWNER));
        Notes::replace(&db, lang, Some(&active), None).unwrap();
        assert!(active.append(&db, lang, &mut context).is_err());
        assert!(Notes::load(&db, lang).unwrap().is_none());
        assert!(!db.exists());
    }

    #[test]
    fn learner_memory_cleared_in_another_window_stops_send_before_startup() {
        use super::super::{Request, Sessions};
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("lexdistill.db");
        let lang = Language::En;
        let note = Notes::new(lang, "阅读", "", true).unwrap();
        Notes::replace(&db, lang, None, Some(&note)).unwrap();
        Notes::replace(&db, lang, Some(&note), None).unwrap();
        let service = Sessions::default();
        let request = Request::Send {
            saved_id: None,
            learning: false,
            previous: None,
            text: "练习".into(),
            runtime_id: "codex-native".into(),
            model: None,
            effort: None,
            persona: None,
        };
        assert_eq!(
            service
                .apply_with_notes(&db, lang, request, Some(&note))
                .err(),
            Some(STALE)
        );
        assert!(service.slot(lang).lock().unwrap().is_none());
    }

    #[test]
    fn learner_memory_rejects_invalid_or_foreign_notes_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("lexdistill.db");
        let lang = Language::Ko;
        assert!(Notes::new(lang, " ", "", true).is_err());
        assert!(Notes::new(lang, &"学".repeat(301), "", true).is_err());
        let ok = Notes::new(lang, "目标", "", true).unwrap();
        let mut foreign = ok.clone();
        foreign.owner = "other".into();
        for bad in [
            serde_json::to_vec(&foreign).unwrap(),
            b"{}".to_vec(),
            vec![b' '; MAX as usize + 1],
        ] {
            fs::write(file(&db, lang), &bad).unwrap();
            assert!(Notes::load(&db, lang).is_err());
            assert!(Notes::replace(&db, lang, None, Some(&ok)).is_err());
            assert_eq!(fs::read(file(&db, lang)).unwrap(), bad);
        }
    }
}
