//! The Gateway owns the short-lived teaching task. Recheck the saved word and
//! exact lesson at commit time, even when the tool has already read its context.
use crate::desktop::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    changed,
    dictionary_packages::present,
    evidence, timestamp,
    vocabulary_card::trimmed,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Submission {
    task_id: String,
    session_id: String,
    language: Language,
    target: Target,
    content: Content,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Target {
    Global {
        vocabulary_id: String,
    },
    Textbook {
        vocabulary_id: String,
        textbook_vocabulary_id: String,
        document_id: String,
        chapter_id: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(try_from = "String")]
struct Text(String);
impl TryFrom<String> for Text {
    type Error = &'static str;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.is_empty() || trimmed(&value) != value {
            Err("expected nonempty normalized text")
        } else {
            Ok(Self(value))
        }
    }
}

#[derive(Deserialize, Serialize)]
enum Origin {
    #[serde(rename = "AI")]
    Ai,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Content {
    source: Origin,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    explanation: Option<Text>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    scenarios: Option<Vec<Scenario>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pitfalls: Option<Vec<Text>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    quiz: Option<Quiz>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Scenario {
    title: Text,
    dialogue: Vec<Line>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    note: Option<Text>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Line {
    speaker: Text,
    text: Text,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    translation: Option<Text>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Quiz {
    prompt: Text,
    answer: Text,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    explanation: Option<Text>,
}

struct State {
    version: u32,
    payload: Option<String>,
    updated_at: Option<String>,
    session_id: Option<String>,
}
impl State {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            version: row.get(0)?,
            payload: row.get(1)?,
            updated_at: row.get(2)?,
            session_id: row.get(3)?,
        })
    }
    fn matches(&self, version: u32, payload: &str, stamp: &str, session: &str) -> bool {
        self.version == version
            && self.payload.as_deref() == Some(payload)
            && self.updated_at.as_deref() == Some(stamp)
            && self.session_id.as_deref() == Some(session)
    }
}
impl Submission {
    fn validate(&self) -> Result<(), Error> {
        if self.task_id.trim().is_empty()
            || self.task_id.len() > 128
            || self.session_id.trim().is_empty()
            || self
                .content
                .scenarios
                .as_ref()
                .is_some_and(|s| s.len() > 3 || s.iter().any(|scene| scene.dialogue.is_empty()))
            || self.content.pitfalls.as_ref().is_some_and(|p| p.len() > 5)
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }

    fn state(&self, tx: &Connection, user: &str) -> Result<State, Error> {
        let lang = self.language.code();
        match &self.target {
            Target::Global { vocabulary_id } => tx.query_row(
              "SELECT learning_version,learning_json,learning_updated_at,learning_session_id
               FROM global_vocabulary WHERE id=?1 AND user_id=?2 AND language=?3",
              params![vocabulary_id,user,lang],
              State::read,
            ).optional()?.ok_or(Error::NotFound),
            Target::Textbook { vocabulary_id, textbook_vocabulary_id, document_id, chapter_id } => tx.query_row(
              "SELECT t.learning_version,t.learning_json,t.learning_updated_at,t.learning_session_id
               FROM textbook_vocabulary t
               JOIN documents d ON d.id=t.document_id
               JOIN global_vocabulary g ON g.id=t.vocabulary_id
                 AND g.user_id=d.user_id AND g.language=d.language
               WHERE t.id=?1 AND d.user_id=?2 AND d.language=?3 AND t.vocabulary_id=?4
                 AND t.document_id=?5 AND t.chapter_id=?6",
               params![textbook_vocabulary_id,user,lang,vocabulary_id,document_id,chapter_id],
               State::read,
            ).optional()?.ok_or(Error::Stale),
        }
    }

    fn receipt(&self, version: u32, stamp: &str) -> Value {
        json!({"taskId":self.task_id,"language":self.language,"target":self.target,"version":version,"updatedAt":stamp})
    }
}

impl Catalog {
    pub(in crate::desktop) fn resolve_word(
        &self,
        path: &Path,
        user: &str,
        id: &str,
    ) -> Result<Value, PrepareError> {
        if id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        let row = self
            .checked_reader(path)?
            .query_row(
                "SELECT g.id,g.language FROM textbook_vocabulary t
           JOIN documents d ON t.document_id=d.id
           JOIN global_vocabulary g ON t.vocabulary_id=g.id
             AND g.user_id=d.user_id AND g.language=d.language
           WHERE t.id=?1 AND d.user_id=?2",
                params![id, user],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        let word = match row {
            Some((vocab, lang)) => json!({"vocabularyId":vocab,"language":Language::parse(&lang)?}),
            None => Value::Null,
        };
        Ok(json!({"textbookVocabularyId":id,"word":word}))
    }

    pub(in crate::desktop) fn save_learning(
        &self,
        path: &Path,
        user: &str,
        input: &Submission,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        input.validate()?;
        let key = format!("vocabulary:{}", input.task_id);
        let payload = serde_json::to_string(&input.content).map_err(|_| Error::Invalid)?;
        self.checked_write(path, user, |tx| {
            let current = input.state(tx, user)?;
            let previous = tx
                .query_row(
                    "SELECT event_hash,created_at FROM coach_progress_receipts
                 WHERE user_id=?1 AND request_id=?2",
                    params![user, key],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            // A lost reply may be recovered only while the same version is still current.
            if let Some((hash, stamp)) = previous {
                if hash != evidence::hash((input, current.version))?
                    || !current.matches(current.version, &payload, &stamp, &input.session_id)
                {
                    return Err(Error::Stale);
                }
                return Ok(input.receipt(current.version, &stamp));
            }
            let version = current.version.checked_add(1).ok_or(Error::Invalid)?;
            let stamp = timestamp(ms)?;
            let (table, id) = match &input.target {
                Target::Global { vocabulary_id } => ("global_vocabulary", vocabulary_id),
                Target::Textbook {
                    textbook_vocabulary_id,
                    ..
                } => ("textbook_vocabulary", textbook_vocabulary_id),
            };
            let update = format!(
                "UPDATE {table} SET learning_json=?1,learning_version=?2,
                 learning_updated_at=?3,learning_session_id=?4
                 WHERE id=?5 AND learning_version=?6"
            );
            changed(tx.execute(
                &update,
                params![
                    payload,
                    version,
                    stamp,
                    input.session_id,
                    id,
                    current.version
                ],
            )?)?;
            changed(tx.execute(
                "INSERT INTO coach_progress_receipts(user_id,request_id,event_hash,created_at)
                 VALUES(?1,?2,?3,?4)",
                params![user, key, evidence::hash((input, version))?, stamp],
            )?)?;
            if !input
                .state(tx, user)?
                .matches(version, &payload, &stamp, &input.session_id)
            {
                return Err(Error::Stale);
            }
            Ok(input.receipt(version, &stamp))
        })
    }
}
