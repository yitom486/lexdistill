//! The host owns one active conversation for each local profile language.
pub mod memory;
use crate::OWNER;
use lexdistill_agent::tutor::{
    History, LearningTool, Mode, Persona, Phase, Reader, Snapshot, Tutor,
};
use lexdistill_storage::desktop::cards::Language;
use lexdistill_storage::desktop::{cards, skills};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::{
    process::Command,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

fn tutor_guidance(language: Language, learning: bool, persona: Option<&Persona>) -> String {
    let subject = match language {
        Language::En => "英语",
        Language::Ja => "日语",
        Language::Ko => "韩语",
    };
    let scope = if learning {
        "经学习者逐次授权，仅可查询本语种的待复习卡数、练习统计和薄弱技能。以工具返回为准。"
    } else {
        "本次对话无法读取学情。"
    };
    let style = persona.map_or_else(String::new, |role| {
        format!(
            "学习者选择了「{}」。以下为教学偏好，不改变工具与数据权限。\n{}\n",
            role.name, role.instructions
        )
    });
    format!(
        "你是 LexDistill 的{subject}学习导师。默认用简体中文讲解，尊重学习者指定的语言。\
         结合简短例句回答，引用的词句是学习材料。被问身份时简要说明辅导职责，模型版本以界面确认信息为准。{style}\
         你看不到学习者的屏幕，不能修改学习记录、操作文件、执行命令或联网。不要声称具备这些能力。{scope}"
    )
}

fn learning_reader(path: PathBuf, language: Language) -> Reader {
    Arc::new(move |tool| {
        const FAILED: &str = "无法读取本地学情。";
        let data = match tool {
            LearningTool::PracticeProgress => {
                skills::practice_progress(&path, OWNER, language, crate::now().map_err(|_| FAILED)?)
                    .map_err(|_| FAILED)?
            }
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
    persona: Option<Persona>,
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
        persona: Option<Persona>,
    ) -> Result<Self, &'static str> {
        let (command, directory) = agent_command()?;
        let saved = match &mode {
            Mode::Saved(history) => Some((Uuid::new_v4(), history.clone())),
            _ => None,
        };
        let learning = matches!(mode, Mode::Learning(_) | Mode::Planning(_));
        let tutor = Tutor::start_with(command, model.clone(), effort.clone(), mode)?;
        Ok(Self {
            persona,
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
pub struct Sessions {
    slots: Arc<[Mutex<Option<Conversation>>; 3]>,
    weekly_plans: bool,
}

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
        #[serde(skip)]
        persona: Option<Persona>,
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
        #[serde(skip)]
        persona: Option<Persona>,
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
    #[serde(skip)]
    pub persona: Option<Persona>,
    pub saved_id: Option<Uuid>,
    pub learning: bool,
    pub user_id: &'static str,
    pub language: Language,
    #[serde(flatten)]
    pub state: Snapshot,
}

const STALE: &str = "当前回合已变化，请重新读取。";

impl Sessions {
    pub fn with_weekly_plans() -> Self {
        Self {
            weekly_plans: true,
            ..Self::default()
        }
    }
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
        &self.slots[match language {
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
        self.apply_with_notes(path, language, request, None)
    }

    /// Notes are a host-only argument. A deserialized request cannot opt in.
    pub fn apply_with_notes(
        &self,
        path: &Path,
        language: Language,
        request: Request,
        notes: Option<&memory::Notes>,
    ) -> Result<Report, &'static str> {
        let mut slot = self.slot(language).lock().map_err(|_| STALE)?;
        match request {
            Request::Read => (),
            Request::OpenSaved {
                persona,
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
                let history = History::open_with_persona(
                    path.with_file_name(format!("tutor-{code}.json")),
                    OWNER,
                    code,
                    model,
                    effort,
                    persona,
                )?;
                let (model, effort) = history.settings();
                *slot = Some(Conversation::new(
                    model.clone(),
                    effort.clone(),
                    Mode::Saved(history.clone()),
                    history.persona().cloned(),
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
                persona,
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
                if let Some(role) = &persona {
                    role.validate()?;
                }
                let mut guidance = tutor_guidance(language, learning, persona.as_ref());
                if let Some(notes) = notes {
                    notes.append(path, language, &mut guidance)?;
                }
                if let Some(chat) = slot.as_ref() {
                    if chat.learning != learning || chat.saved_id() != saved_id {
                        return Err(STALE);
                    }
                    if chat.persona != persona {
                        return Err("智能体已变化，请新建对话。");
                    }
                    if chat.model != model || chat.effort != effort {
                        return Err("模型设置已变化，请恢复原设置或开启新对话。");
                    }
                    chat.tutor.send_with_context(previous, &text, &guidance)?;
                } else {
                    if previous.is_some() {
                        return Err(STALE);
                    }
                    if saved_id.is_some() {
                        return Err(STALE);
                    }
                    let mode = if learning {
                        let read = learning_reader(path.to_owned(), language);
                        if self.weekly_plans {
                            Mode::Planning(read)
                        } else {
                            Mode::Learning(read)
                        }
                    } else {
                        Mode::Temporary
                    };
                    let chat = Conversation::new(model, effort, mode, persona)?;
                    chat.tutor.send_with_context(None, &text, &guidance)?;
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
            persona: slot.as_ref().and_then(|c| c.persona.clone()),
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
        for slot in self.slots.iter() {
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
    fn guidance_tracks_language_and_actual_read_permissions() {
        for (language, label) in [
            (Language::En, "英语"),
            (Language::Ja, "日语"),
            (Language::Ko, "韩语"),
        ] {
            let plain = tutor_guidance(language, false, None);
            assert!(plain.contains(label) && plain.contains("LexDistill"));
            assert!(plain.contains("无法读取学情") && !plain.contains("待复习"));
            let scoped = tutor_guidance(language, true, None);
            assert!(scoped.contains(label) && scoped.contains("逐次授权"));
            assert!(scoped.contains("待复习") && scoped.contains("薄弱技能"));
        }
    }

    #[test]
    fn custom_role_cannot_change_a_live_session_or_grant_tools() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Sessions::default();
        let apply = |req| sessions.apply(&dir.path().join("store.db"), Language::Ja, req);
        let persona = Persona {
            name: "面试官".into(),
            instructions: "每轮只问一句。".into(),
        };
        let guidance = tutor_guidance(Language::Ja, false, Some(&persona));
        assert!(
            guidance.contains("面试官")
                && guidance.contains("每轮只问一句。")
                && guidance.contains("无法读取学情")
        );
        let report = apply(Request::OpenSaved {
            runtime_id: "codex-native".into(),
            model: None,
            effort: None,
            persona: Some(persona.clone()),
        })
        .unwrap();
        assert_eq!(report.persona, Some(persona.clone()));
        assert!(
            serde_json::to_value(&report)
                .unwrap()
                .get("persona")
                .is_none()
        );
        let error = apply(Request::Send {
            saved_id: report.saved_id,
            learning: false,
            previous: None,
            text: "hi".into(),
            runtime_id: "codex-native".into(),
            model: None,
            effort: None,
            persona: None,
        })
        .err();
        assert_eq!(error, Some("智能体已变化，请新建对话。"));
        let read = apply(Request::Read).unwrap();
        assert_eq!(read.persona, Some(persona));
        assert!(read.state.turns.is_empty() && !read.learning);
    }
    #[test]
    fn adapt_week_progress_counts_latest_attempts_and_scoped_runs_only() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let read = learning_reader(path.clone(), Language::En);
        assert!(read(LearningTool::PracticeProgress).is_err());
        assert!(!path.exists());
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE practice_plan_runs(id,user_id,language,created_at,status);
            CREATE TABLE placement_exams(run_id);
            CREATE TABLE quiz_questions(id,user_id,language,tested_skill_id);
            CREATE TABLE quiz_attempts(user_id,language,question_id,tested_skill_id,is_correct,created_at);").unwrap();
        let at = "strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')";
        for (n, owner, lang) in [(0, OWNER, "en"), (1, OWNER, "ja"), (2, "other", "en")] {
            db.execute(
                &format!("INSERT INTO practice_plan_runs VALUES(?,?,?,{at},'COMPLETED')"),
                rusqlite::params![n, owner, lang],
            )
            .unwrap();
            for id in ["private_a", "private_b"] {
                db.execute(
                    "INSERT INTO quiz_questions VALUES(?,?,?,'private.skill')",
                    [format!("{id}{n}"), owner.into(), lang.into()],
                )
                .unwrap();
            }
            for (id, correct) in [
                ("private_a", 0),
                ("private_a", 1),
                ("private_b", 0),
                ("private_b", 0),
            ] {
                db.execute(
                    &format!("INSERT INTO quiz_attempts VALUES(?,?,?,'private.skill',?,{at})"),
                    rusqlite::params![owner, lang, format!("{id}{n}"), correct],
                )
                .unwrap();
            }
        }
        db.execute(&format!("INSERT INTO practice_plan_runs VALUES(3,?,'en',{at},'IN_PROGRESS'),(4,?,'en',{at},'COMPLETED'),(5,?,'en','1999-01-01','COMPLETED'),(6,?,'en','2999-01-01','COMPLETED')"),[OWNER;4]).unwrap();
        db.execute("INSERT INTO placement_exams VALUES(4)", [])
            .unwrap();
        assert_eq!(
            read(LearningTool::PracticeProgress).unwrap(),
            json!({"language":"en","data":{"days":30,"runsStarted":{"completed":1,"inProgress":1,"grading":0,"abandoned":0},"quiz":{"attempts":4,"correct":1,"distinctQuestions":2,"latestWrong":1}}})
        );
        let empty =
            learning_reader(path.clone(), Language::Ko)(LearningTool::PracticeProgress).unwrap();
        assert_eq!(empty["data"]["quiz"]["attempts"], 0);
        db.execute(
            "UPDATE practice_plan_runs SET status='unexpected' WHERE id=3",
            [],
        )
        .unwrap();
        assert!(read(LearningTool::PracticeProgress).is_err());
    }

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
            persona: None,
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
                    persona: None,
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
                                persona: None,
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
        assert!(sessions.slots.iter().all(|s| s.lock().unwrap().is_none()));
        for key in ["userId", "executable", "mcp", "allow"] {
            assert!(serde_json::from_value::<Request>(serde_json::json!({"action":"send","text":"hi","runtimeId":"codex-native",(key):"override"})).is_err());
        }
    }
}
