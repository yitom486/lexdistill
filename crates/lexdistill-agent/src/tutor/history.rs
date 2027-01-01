//! One explicitly opened text thread. Never serialize tools, approvals or provider credentials.
use super::{Phase, Snapshot, Turn};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::PathBuf,
    sync::Arc,
};
use tempfile::NamedTempFile;

const IO: &str = "无法读写长期对话，请检查本地目录。";
const BAD: &str = "长期对话记录损坏或档案不匹配，未覆盖原记录。";
const MAX: u64 = 20 * 1024 * 1024;

/// A learner's presentation preferences, never a tool or authorization policy.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Persona {
    pub name: String,
    pub instructions: String,
}

impl Persona {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.trim().is_empty()
            || self.name.trim() != self.name
            || self.name.chars().count() > 32
            || self.name.chars().any(char::is_control)
        {
            return Err("请输入 1–32 个字符的单行智能体名称。");
        }
        if self.instructions.trim().is_empty()
            || self.instructions.chars().count() > 2000
            || self
                .instructions
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err("角色说明需为 1–2000 个字符，请移除无效控制字符。");
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    owner: String,
    language: String,
    model: Option<String>,
    effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    persona: Option<Persona>,
    session: String,
    pending: bool,
    turns: Vec<Turn>,
}

pub struct History {
    path: PathBuf,
    _lock: File,
    initial: Record,
}

impl History {
    pub fn open(
        path: PathBuf,
        owner: &str,
        language: &str,
        model: Option<String>,
        effort: Option<String>,
    ) -> Result<Arc<Self>, &'static str> {
        Self::open_with_persona(path, owner, language, model, effort, None)
    }

    pub fn open_with_persona(
        path: PathBuf,
        owner: &str,
        language: &str,
        model: Option<String>,
        effort: Option<String>,
        persona: Option<Persona>,
    ) -> Result<Arc<Self>, &'static str> {
        if let Some(role) = &persona {
            role.validate()?;
        }
        let dir = path.parent().ok_or(IO)?;
        fs::create_dir_all(dir).map_err(|_| IO)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_extension("lock"))
            .map_err(|_| IO)?;
        lock.try_lock().map_err(|_| "长期对话已被其他窗口占用。")?;
        let initial = match File::open(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => Record {
                version: if persona.is_some() { 2 } else { 1 },
                persona,
                owner: owner.into(),
                language: language.into(),
                model,
                effort,
                session: String::new(),
                pending: false,
                turns: vec![],
            },
            Err(_) => return Err(IO),
            Ok(file) => {
                let mut bytes = Vec::new();
                file.take(MAX + 1).read_to_end(&mut bytes).map_err(|_| IO)?;
                if bytes.len() as u64 > MAX {
                    return Err(BAD);
                }
                let row: Record = serde_json::from_slice(&bytes).map_err(|_| BAD)?;
                let mut ids = std::collections::HashSet::new();
                if !matches!((row.version, &row.persona), (1, None) | (2, Some(_)))
                    || row
                        .persona
                        .as_ref()
                        .is_some_and(|role| role.validate().is_err())
                    || row.owner != owner
                    || row.language != language
                    || !crate::worker::valid(&row.session)
                    || !(1..=20).contains(&row.turns.len())
                    || row.turns.iter().enumerate().any(|(i, t)| {
                        !ids.insert(t.id)
                            || t.question.trim().is_empty()
                            || t.question.len() > 16 * 1024
                            || t.answer.len() > 128 * 1024
                            || (t.answer.trim().is_empty()
                                && !t.cancelled
                                && !(row.pending && i + 1 == row.turns.len()))
                    })
                {
                    return Err(BAD);
                }
                row
            }
        };
        Ok(Arc::new(Self {
            path,
            _lock: lock,
            initial,
        }))
    }

    pub fn persona(&self) -> Option<&Persona> {
        self.initial.persona.as_ref()
    }

    pub fn settings(&self) -> (&Option<String>, &Option<String>) {
        (&self.initial.model, &self.initial.effort)
    }
    pub(super) fn session(&self) -> Option<&str> {
        (!self.initial.session.is_empty()).then_some(&self.initial.session)
    }
    pub(super) fn snapshot(&self) -> Snapshot {
        let mut state = Snapshot {
            turns: self.initial.turns.clone(),
            ..Snapshot::default()
        };
        if self.initial.pending {
            state.phase = Phase::Failed;
            state.error = Some("上次回答中断，结果未确认。记录仅供查看，未重新发送。");
        }
        state
    }
    pub(super) fn record(
        &self,
        session: &str,
        turns: &[Turn],
        pending: bool,
    ) -> Result<(), &'static str> {
        let mut file = NamedTempFile::new_in(self.path.parent().ok_or(IO)?).map_err(|_| IO)?;
        let row = Record {
            version: self.initial.version,
            persona: self.initial.persona.clone(),
            owner: self.initial.owner.clone(),
            language: self.initial.language.clone(),
            model: self.initial.model.clone(),
            effort: self.initial.effort.clone(),
            session: session.to_owned(),
            pending,
            turns: turns.to_vec(),
        };
        serde_json::to_writer(&mut file, &row).map_err(|_| IO)?;
        file.as_file().sync_all().map_err(|_| IO)?;
        file.persist(&self.path).map_err(|_| IO)?;
        #[cfg(unix)]
        File::open(self.path.parent().ok_or(IO)?)
            .and_then(|f| f.sync_all())
            .map_err(|_| IO)?;
        Ok(())
    }
    pub fn forget(&self) -> Result<(), &'static str> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(_) => Err(IO),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_persona_is_validated_and_pinned_across_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("thread.json");
        let role = Persona {
            name: "口语教练".into(),
            instructions: "每轮问一句。".into(),
        };
        let h = History::open_with_persona(path.clone(), "a", "ja", None, None, Some(role.clone()))
            .unwrap();
        let turn = Turn {
            id: uuid::Uuid::new_v4(),
            question: "こんにちは".into(),
            answer: "你好".into(),
            cancelled: false,
        };
        h.record("s", &[turn], false).unwrap();
        drop(h);
        let h = History::open(path.clone(), "a", "ja", None, None).unwrap();
        assert_eq!(h.persona(), Some(&role));
        drop(h);
        let mut doc: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        doc["persona"]["instructions"] = " ".into();
        fs::write(&path, doc.to_string()).unwrap();
        assert!(History::open(path.clone(), "a", "ja", None, None).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), doc.to_string());
    }

    #[test]
    fn interrupted_history_never_replays_or_crosses_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("thread.json");
        let open = |owner, language| History::open(path.clone(), owner, language, None, None);
        let h = open("a", "en").unwrap();
        assert!(open("a", "en").is_err());
        let turn = Turn {
            id: uuid::Uuid::new_v4(),
            question: "question".into(),
            answer: String::new(),
            cancelled: false,
        };
        h.record("s", &[turn], true).unwrap();
        drop(h);
        assert!(open("b", "en").is_err());
        assert!(open("a", "ja").is_err());
        let h = open("a", "en").unwrap();
        assert_eq!(h.snapshot().phase, Phase::Failed);
        h.forget().unwrap();
        drop(h);
        assert!(!path.exists());
        fs::write(&path, "{").unwrap();
        assert!(open("a", "en").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }
}
