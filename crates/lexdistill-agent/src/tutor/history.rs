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

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    owner: String,
    language: String,
    model: Option<String>,
    effort: Option<String>,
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
                version: 1,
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
                if row.version != 1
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
            version: 1,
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
