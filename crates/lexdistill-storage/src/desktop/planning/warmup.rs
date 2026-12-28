//! Keep the answer key and remaining questions on the storage side of IPC.
use super::{Deserialize, Error, HashMap, Language, Resources, Serialize};
use chrono::{DateTime, NaiveDate};
use serde_json::{Value, json};

pub(super) type Bank = HashMap<String, HashMap<String, Vec<[String; 4]>>>;
#[derive(Deserialize, Serialize)]
struct Question {
    id: String,
    kind: String,
    prompt: String,
    choices: [String; 2],
}
impl Question {
    fn valid(&self) -> bool {
        !self.id.is_empty()
            && !self.prompt.is_empty()
            && matches!(self.kind.as_str(), "conversation" | "reading")
    }
}
#[derive(Deserialize, Serialize)]
struct Draw {
    #[serde(flatten)]
    question: Question,
    answer: u8,
    feedback: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Review {
    #[serde(flatten)]
    question: Question,
    choice: u8,
    correct: bool,
    feedback: String,
    answered_at: String,
}
#[derive(Deserialize, Serialize)]
struct Snapshot {
    language: Language,
    goal: String,
    conversation: bool,
    minutes: u8,
    paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    resumed: Option<bool>,
    revision: u64,
    queue: Vec<Draw>,
    history: Vec<Review>,
}
impl Snapshot {
    fn valid(&self, lang: Language) -> bool {
        self.language == lang
            && matches!(self.minutes, 2 | 4 | 6)
            && self.history.len() * 2 <= usize::from(self.minutes)
            && !self.queue.is_empty()
            && self
                .queue
                .iter()
                .all(|q| q.question.valid() && q.answer <= 1 && !q.feedback.is_empty())
            && self.history.iter().all(|r| {
                r.question.valid()
                    && r.choice <= 1
                    && !r.feedback.is_empty()
                    && r.answered_at.ends_with('Z')
                    && DateTime::parse_from_rfc3339(&r.answered_at).is_ok()
            })
    }
    fn view(&self) -> Value {
        let current =
            (self.history.len() * 2 < usize::from(self.minutes)).then(|| &self.queue[0].question);
        let mut view = json!({"goal":self.goal,"conversation":self.conversation,"minutes":self.minutes,
            "revision":self.revision,"paused":self.paused,"history":self.history,"current":current});
        if let Some(resumed) = self.resumed {
            view["resumed"] = json!(resumed);
        }
        view
    }
}
impl Resources {
    fn read_warmup(&self, raw: &str, lang: Language) -> Result<Snapshot, Error> {
        let state: Snapshot = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
        if !state.valid(lang) || !self.exams.contains_key(&state.goal) {
            return Err(Error::Invalid);
        }
        Ok(state)
    }

    pub(super) fn warmup(
        &self,
        raw: Option<&str>,
        lang: Language,
        date: NaiveDate,
        goal: &str,
        conversation: bool,
    ) -> Result<(String, Value), Error> {
        let exam = *self.exams.get(goal).ok_or(Error::Invalid)?;
        let conversation = conversation || goal == "DAILY_CONVERSATION";
        let mut minutes = 4;
        let mut revision = 0;
        if let Some(raw) = raw {
            let prev = self.read_warmup(raw, lang)?;
            if prev.paused
                || prev.resumed == Some(true)
                || !prev.history.is_empty()
                || (prev.goal == goal && prev.conversation == conversation)
            {
                return Ok((raw.into(), prev.view()));
            }
            minutes = prev.minutes;
            revision = prev.revision.checked_add(1).ok_or(Error::Invalid)?;
        }
        let kinds: &[&str] = match (conversation, exam) {
            (true, true) => &["conversation", "reading"],
            (true, false) => &["conversation"],
            _ => &["reading"],
        };
        let day = (date - DateTime::UNIX_EPOCH.date_naive())
            .num_days()
            .unsigned_abs() as usize;
        let bank = self.bank.get(lang.code()).ok_or(Error::Invalid)?;
        let mut queue = vec![];
        for round in 0..4 {
            for &kind in kinds {
                let items = bank
                    .get(kind)
                    .filter(|v| !v.is_empty())
                    .ok_or(Error::Invalid)?;
                let index = (day + round) % items.len();
                let [prompt, right, wrong, feedback] = items[index].clone();
                let answer = ((day + queue.len()) % 2) as u8;
                let choices = if answer == 0 {
                    [right, wrong]
                } else {
                    [wrong, right]
                };
                queue.push(Draw {
                    question: Question {
                        id: format!("{}-{kind}-{index}", lang.code()),
                        kind: kind.into(),
                        prompt,
                        choices,
                    },
                    answer,
                    feedback,
                });
            }
        }
        let state = Snapshot {
            language: lang,
            goal: goal.into(),
            conversation,
            minutes,
            paused: false,
            resumed: None,
            revision,
            queue,
            history: vec![],
        };
        Ok((
            serde_json::to_string(&state).map_err(|_| Error::Invalid)?,
            state.view(),
        ))
    }
}

// A revision identifies one screen of a plan. Check it inside the same write
// transaction as grading so two windows cannot consume the same question.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WarmupCommand {
    pub plan_id: String,
    pub language: Language,
    pub date: String,
    revision: u64,
    action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Duration { minutes: u8 },
    Replace {},
    Pause {},
    Resume {},
    Answer { item_id: String, choice: u8 },
}
impl Snapshot {
    fn apply(&mut self, action: Action, now: i64) -> Result<(), Error> {
        let elapsed = self.history.len() * 2;
        if self.paused && !matches!(action, Action::Resume {}) {
            return Err(Error::Stale);
        }
        match action {
            Action::Duration { minutes } => {
                if !matches!(minutes, 2 | 4 | 6) || usize::from(minutes) < elapsed {
                    return Err(Error::Invalid);
                }
                self.minutes = minutes;
            }
            Action::Resume {} if self.paused => {
                self.paused = false;
                self.resumed = Some(true);
            }
            Action::Resume {} => return Err(Error::Stale),
            _ if elapsed == usize::from(self.minutes) => return Err(Error::Stale),
            Action::Pause {} => self.paused = true,
            Action::Replace {} => {
                let current = &self.queue[0].question;
                let index = self
                    .queue
                    .iter()
                    .position(|item| {
                        item.question.kind == current.kind && item.question.id != current.id
                    })
                    .ok_or(Error::Stale)?;
                self.queue.swap(0, index);
            }
            Action::Answer { item_id, choice } => {
                if choice > 1 || item_id.is_empty() {
                    return Err(Error::Invalid);
                }
                if self.queue[0].question.id != item_id {
                    return Err(Error::Stale);
                }
                let Draw {
                    question,
                    answer,
                    feedback,
                } = self.queue.remove(0);
                self.history.push(Review {
                    question,
                    choice,
                    correct: choice == answer,
                    feedback,
                    answered_at: super::timestamp(now)?,
                });
            }
        }
        self.revision = self.revision.checked_add(1).ok_or(Error::Invalid)?;
        Ok(())
    }
}

impl super::Catalog {
    pub fn update_warmup(
        &self,
        path: &super::Path,
        user: &str,
        command: WarmupCommand,
        now: i64,
    ) -> Result<Value, super::PrepareError> {
        use rusqlite::{OptionalExtension, params};
        let WarmupCommand {
            plan_id,
            language,
            date,
            revision,
            action,
        } = command;
        super::daily::plan_date(&date)?;
        if plan_id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path, user, |tx| {
            let raw = tx
                .query_row(
                    "SELECT warmup_json FROM daily_study_plans
                 WHERE id=?1 AND user_id=?2 AND language=?3 AND plan_date=?4",
                    params![plan_id, user, language.code(), date],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
                .ok_or(Error::Stale)?;
            let mut state = self.planning.read_warmup(&raw, language)?;
            if state.revision != revision {
                return Err(Error::Stale);
            }
            state.apply(action, now)?;
            if !state.valid(language) {
                return Err(Error::Invalid);
            }
            let next = serde_json::to_string(&state).map_err(|_| Error::Invalid)?;
            super::super::changed(tx.execute(
                "UPDATE daily_study_plans SET warmup_json=?1
                 WHERE id=?2 AND user_id=?3 AND language=?4 AND plan_date=?5",
                params![next, plan_id, user, language.code(), date],
            )?)?;
            Ok(state.view())
        })
    }
}
