//! The host owns one active conversation for each local profile language.
use crate::OWNER;
use lexdistill_agent::tutor::{History, LearningTool, Mode, Phase, Reader, Snapshot, Tutor};
use lexdistill_storage::desktop::cards::Language;
use lexdistill_storage::desktop::{cards, skills};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::{
    process::Command,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

fn learning_reader(path: PathBuf, language: Language) -> Reader {
    Arc::new(move |tool| {
        const FAILED: &str = "无法读取本地学情。";
        let data = match tool {
            LearningTool::DueCards => {
                let due =
                    cards::count_due(&path, OWNER, language, crate::now().map_err(|_| FAILED)?)
                        .map_err(|_| FAILED)?;
                serde_json::json!({"dueCards":due})
            }
            LearningTool::SkillTotals => {
                let radar = skills::read(&path, OWNER, language).map_err(|_| FAILED)?;
                serde_json::json!(radar.totals())
            }
            LearningTool::WeakSkills => {
                let radar = skills::read(&path, OWNER, language).map_err(|_| FAILED)?;
                serde_json::json!({"weakSkills":radar.weak_skill_counts().map_err(|_|FAILED)?})
            }
        };
        Ok(serde_json::json!({"language":language,"data":data}))
    })
}

struct Conversation {
    saved: Option<(Uuid, Arc<History>)>,
    learning: bool,
    tutor: Tutor,
    // Dropped after the worker has exited.
    _directory: tempfile::TempDir,
    model: Option<String>,
    effort: Option<String>,
}

pub fn agent_command() -> Result<(Command, tempfile::TempDir), &'static str> {
    let directory = tempfile::tempdir().map_err(|_| "无法创建临时会话目录。")?;
    let mut command = Command::new(std::env::current_exe().map_err(|_| "无法定位桌面程序。")?);
    command.arg("--agent-stdio").current_dir(directory.path());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    Ok((command, directory))
}
impl Conversation {
    fn new(
        model: Option<String>,
        effort: Option<String>,
        mode: Mode,
    ) -> Result<Self, &'static str> {
        let (command, directory) = agent_command()?;
        let saved = match &mode {
            Mode::Saved(history) => Some((Uuid::new_v4(), history.clone())),
            _ => None,
        };
        let learning = matches!(mode, Mode::Learning(_));
        let tutor = Tutor::start_with(command, model.clone(), effort.clone(), mode)?;
        Ok(Self {
            saved,
            learning,
            tutor,
            _directory: directory,
            model,
            effort,
        })
    }
    fn saved_id(&self) -> Option<Uuid> {
        self.saved.as_ref().map(|s| s.0)
    }
}

#[derive(Clone, Default)]
pub struct Sessions(Arc<[Mutex<Option<Conversation>>; 3]>);

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Read,
    OpenSaved {
        runtime_id: String,
        model: Option<String>,
        effort: Option<String>,
    },
    CloseSaved {
        saved_id: Uuid,
        previous: Option<Uuid>,
        forget: bool,
    },
    Send {
        saved_id: Option<Uuid>,
        #[serde(default)]
        learning: bool,
        previous: Option<Uuid>,
        text: String,
        runtime_id: String,
        model: Option<String>,
        effort: Option<String>,
    },
    Answer {
        turn_id: Uuid,
        ticket: Uuid,
        allow: bool,
    },
    Stop {
        turn_id: Uuid,
    },
    Reset {
        turn_id: Uuid,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub saved_id: Option<Uuid>,
    pub learning: bool,
    pub user_id: &'static str,
    pub language: Language,
    #[serde(flatten)]
    pub state: Snapshot,
}

const STALE: &str = "当前回合已变化，请重新读取。";

impl Sessions {
    /// Read-only subscription for the selected profile and current turn.
    pub fn follow(
        &self,
        language: Language,
        saved_id: Option<Uuid>,
        turn: Uuid,
        offset: usize,
    ) -> Result<lexdistill_agent::tutor::Updates, &'static str> {
        let slot = self.slot(language).lock().map_err(|_| STALE)?;
        let chat = slot
            .as_ref()
            .filter(|c| c.saved_id() == saved_id)
            .ok_or(STALE)?;
        chat.tutor.follow(turn, offset)
    }

    fn slot(&self, language: Language) -> &Mutex<Option<Conversation>> {
        &self.0[match language {
            Language::En => 0,
            Language::Ja => 1,
            Language::Ko => 2,
        }]
    }

    pub fn apply(
        &self,
        path: &Path,
        language: Language,
        request: Request,
    ) -> Result<Report, &'static str> {
        let mut slot = self.slot(language).lock().map_err(|_| STALE)?;
        match request {
            Request::Read => (),
            Request::OpenSaved {
                runtime_id,
                model,
                effort,
            } => {
                if slot.is_some() {
                    return Err(STALE);
                }
                if runtime_id != "codex-native" {
                    return Err("长期对话仅支持本机 ChatGPT。");
                }
                let code = match language {
                    Language::En => "en",
                    Language::Ja => "ja",
                    Language::Ko => "ko",
                };
                let history = History::open(
                    path.with_file_name(format!("tutor-{code}.json")),
                    OWNER,
                    code,
                    model,
                    effort,
                )?;
                let (model, effort) = history.settings();
                *slot = Some(Conversation::new(
                    model.clone(),
                    effort.clone(),
                    Mode::Saved(history),
                )?);
            }
            Request::CloseSaved {
                saved_id,
                previous,
                forget,
            } => {
                let chat = slot.as_ref().ok_or(STALE)?;
                let view = chat.tutor.snapshot();
                if chat.saved_id() != Some(saved_id)
                    || previous != view.turns.last().map(|t| t.id)
                    || !matches!(view.phase, Phase::Ready | Phase::Failed)
                {
                    return Err(STALE);
                }
                if forget {
                    chat.saved.as_ref().ok_or(STALE)?.1.forget()?;
                }
                *slot = None;
            }
            Request::Send {
                saved_id,
                learning,
                previous,
                text,
                runtime_id,
                model,
                effort,
            } => {
                if runtime_id != "codex-native" {
                    return Err("导师目前仅支持本机 ChatGPT，未切换你的模型设置。");
                }
                if let Some(chat) = slot.as_ref() {
                    if chat.learning != learning || chat.saved_id() != saved_id {
                        return Err(STALE);
                    }
                    if chat.model != model || chat.effort != effort {
                        return Err("模型设置已变化，请恢复原设置或开启新对话。");
                    }
                    chat.tutor.send(previous, &text)?;
                } else {
                    if previous.is_some() {
                        return Err(STALE);
                    }
                    if saved_id.is_some() {
                        return Err(STALE);
                    }
                    let mode = if learning {
                        Mode::Learning(learning_reader(path.to_owned(), language))
                    } else {
                        Mode::Temporary
                    };
                    let chat = Conversation::new(model, effort, mode)?;
                    chat.tutor.send(None, &text)?;
                    *slot = Some(chat);
                }
            }
            Request::Answer {
                turn_id,
                ticket,
                allow,
            } => slot
                .as_ref()
                .ok_or(STALE)?
                .tutor
                .answer(turn_id, ticket, allow)?,
            Request::Stop { turn_id } => slot.as_ref().ok_or(STALE)?.tutor.stop(turn_id)?,
            Request::Reset { turn_id } => {
                let view = slot.as_ref().ok_or(STALE)?.tutor.snapshot();
                if slot.as_ref().is_some_and(|c| c.saved.is_some())
                    || view.turns.last().map(|t| t.id) != Some(turn_id)
                    || !matches!(view.phase, Phase::Ready | Phase::Failed)
                {
                    return Err(STALE);
                }
                *slot = None;
            }
        }
        Ok(Report {
            saved_id: slot.as_ref().and_then(Conversation::saved_id),
            learning: slot.as_ref().is_some_and(|c| c.learning),
            user_id: OWNER,
            language,
            state: slot
                .as_ref()
                .map(|chat| chat.tutor.snapshot())
                .unwrap_or_default(),
        })
    }
    pub fn shutdown(&self) {
        for slot in self.0.iter() {
            if let Ok(mut guard) = slot.lock() {
                *guard = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tools_share_only_scoped_counts_without_creating_a_store() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let read = learning_reader(path.clone(), Language::En);
        assert!(read(LearningTool::DueCards).is_err());
        assert!(!path.exists());
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE skill_metrics(user_id,language,skill_id,name,dimension,proficiency,total_attempts,correct_attempts,consecutive_errors,last_practiced_at);
            CREATE TABLE flashcards(user_id,language,fsrs);").unwrap();
        for (owner, lang, skill) in [
            (OWNER, "en", "en.test"),
            (OWNER, "ja", "jp.other"),
            ("other", "en", "en.other"),
        ] {
            db.execute(
                "INSERT INTO skill_metrics VALUES(?,?,?,'private','reading',0.0,3,0,3,'private')",
                [owner, lang, skill],
            )
            .unwrap();
            db.execute(
                "INSERT INTO flashcards VALUES(?,?,json_object('dueAt','2020-01-01'))",
                [owner, lang],
            )
            .unwrap();
        }
        assert_eq!(
            read(LearningTool::DueCards).unwrap(),
            json!({"language":"en","data":{"dueCards":1}})
        );
        assert_eq!(
            read(LearningTool::WeakSkills).unwrap(),
            json!({"language":"en","data":{"weakSkills":[{"skillId":"en.test","attempts":3,"correct":0}]}})
        );
        assert_eq!(
            read(LearningTool::SkillTotals).unwrap()["data"],
            json!({"attempts":3,"correct":0,"accuracy":0.0,"observedSkillCount":1})
        );
        assert!(
            learning_reader(path, Language::Ko)(LearningTool::SkillTotals).unwrap()["data"]
                ["accuracy"]
                .is_null()
        );
    }

    #[test]
    fn saved_slot_requires_its_own_handle_and_never_inherits_tools() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Sessions::default();
        let apply = |req| sessions.apply(&dir.path().join("store.db"), Language::En, req);
        let open = || Request::OpenSaved {
            runtime_id: "codex-native".into(),
            model: None,
            effort: None,
        };
        let first = apply(open()).unwrap().saved_id.unwrap();
        assert!(apply(open()).is_err());
        let close = |saved_id| Request::CloseSaved {
            saved_id,
            previous: None,
            forget: false,
        };
        apply(close(first)).unwrap();
        let second = apply(open()).unwrap().saved_id.unwrap();
        assert_ne!(first, second);
        assert!(apply(close(first)).is_err());
        for (saved_id, learning) in [(None, false), (Some(first), false), (Some(second), true)] {
            assert!(
                apply(Request::Send {
                    saved_id,
                    learning,
                    previous: None,
                    text: "hi".into(),
                    runtime_id: "codex-native".into(),
                    model: None,
                    effort: None
                })
                .is_err()
            );
        }
        apply(close(second)).unwrap();
        assert!(!dir.path().join("tutor-en.json").exists());
    }
    #[test]
    fn reading_and_stale_actions_cannot_open_a_provider() {
        let path = Path::new("unused");
        let sessions = Sessions::default();
        for lang in [Language::En, Language::Ja, Language::Ko] {
            let turn_id = Uuid::new_v4();
            assert!(
                sessions
                    .apply(path, lang, Request::Stop { turn_id })
                    .is_err()
            );
            assert!(
                sessions
                    .apply(path, lang, Request::Reset { turn_id })
                    .is_err()
            );
            for (runtime_id, previous) in [("claude", None), ("codex-native", Some(turn_id))] {
                assert!(
                    sessions
                        .apply(
                            path,
                            lang,
                            Request::Send {
                                saved_id: None,
                                learning: true,
                                runtime_id: runtime_id.into(),
                                previous,
                                text: "test".into(),
                                model: None,
                                effort: None
                            }
                        )
                        .is_err()
                );
            }
            assert!(
                sessions
                    .apply(path, lang, Request::Read)
                    .unwrap()
                    .state
                    .turns
                    .is_empty()
            );
        }
        assert!(sessions.0.iter().all(|s| s.lock().unwrap().is_none()));
        for key in ["userId", "executable", "mcp", "allow"] {
            assert!(serde_json::from_value::<Request>(serde_json::json!({"action":"send","text":"hi","runtimeId":"codex-native",(key):"override"})).is_err());
        }
    }
}
