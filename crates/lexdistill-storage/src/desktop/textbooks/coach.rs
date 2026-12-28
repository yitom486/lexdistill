//! Dialogue practice is scoped to a single user, language and conversation.
//! Only project the active exercise and bounded summaries over the private pipe.
mod review;
use super::{Connection, Error, Value, json, study_search, timestamp};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Query {
    Pending,
    History {
        target_key: String,
        material_key: String,
    },
    Used {
        field: Field,
        keys: Vec<String>,
    },
    Outlook {
        days: Vec<i64>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    Targets,
    Materials,
}

struct Scope<'a> {
    db: &'a Connection,
    user: &'a str,
    language: &'a str,
    thread: &'a str,
}

impl Query {
    pub(super) fn read(
        &self,
        db: &Connection,
        user: &str,
        language: &str,
        thread: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        if !matches!(language, "en" | "ja" | "ko") || thread.encode_utf16().count() > 512 || ms < 0
        {
            return Err(Error::Invalid);
        }
        let scope = Scope {
            db,
            user,
            language,
            thread,
        };
        let value = match self {
            Self::Pending => scope.pending()?,
            Self::History {
                target_key,
                material_key,
            } => {
                if target_key.is_empty() || material_key.is_empty() {
                    return Err(Error::Invalid);
                }
                let mut last = Value::Null;
                scope.reviews(Some(target_key), |item| {
                    last = item.summary()?;
                    Ok(())
                })?;
                let seen=scope.db.query_row("SELECT EXISTS(SELECT 1 FROM coach_cloze WHERE user_id=?1 AND language=?2 AND thread_id=?3 AND material_key=?4)",
                    params![user,language,thread,material_key],|r|r.get::<_,bool>(0))?;
                json!({"last":last,"seen":seen,"asOf":ms})
            }
            Self::Used { field, keys } => scope.used(field, keys)?,
            Self::Outlook { days } => scope.outlook(days, ms)?,
        };
        Ok(json!({"language":language,"threadId":thread,"query":self,"value":value}))
    }
}

impl Scope<'_> {
    fn pending(&self) -> Result<Value, Error> {
        let row=self.db.query_row(
            "SELECT id,document_id,source_ref,quote,answer,choices_json,news_title
             FROM coach_cloze WHERE user_id=?1 AND language=?2 AND thread_id=?3 AND answered_at IS NULL
             AND EXISTS(SELECT 1 FROM learner_profiles WHERE user_id=?1 AND target_language=?2)",
            params![self.user,self.language,self.thread], |r|Ok((
                r.get::<_,i64>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?,
                r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,Option<String>>(6)?
            ))).optional()?;
        let Some((id, doc, reference, quote, answer, raw, title)) = row else {
            return Ok(Value::Null);
        };
        if let Some(doc) = doc {
            if !study_search::matches_source(
                self.db,
                self.user,
                self.language,
                doc,
                &reference,
                &quote,
            )? {
                return Ok(Value::Null);
            }
        } else if title.as_deref().is_none_or(str::is_empty) {
            return Err(Error::Invalid);
        }
        let choices = raw
            .as_deref()
            .map(serde_json::from_str::<Vec<String>>)
            .transpose()
            .map_err(|_| Error::Invalid)?;
        if id <= 0
            || answer.is_empty()
            || !quote.contains(&answer)
            || choices.as_ref().is_some_and(|c| {
                !(3..=4).contains(&c.len())
                    || !c.contains(&answer)
                    || c.iter().collect::<HashSet<_>>().len() != c.len()
            })
        {
            return Err(Error::Invalid);
        }
        Ok(json!({"id":id,"quote":quote,"answer":answer,"choices":choices}))
    }

    fn used(&self, field: &Field, keys: &[String]) -> Result<Value, Error> {
        if keys.is_empty() || keys.len() > 64 || keys.iter().any(String::is_empty) {
            return Err(Error::Invalid);
        }
        let (column, answered) = match field {
            Field::Targets => ("target_key", "AND answered_at IS NOT NULL"),
            Field::Materials => ("material_key", ""),
        };
        let mut stmt = self.db.prepare(&format!(
            "SELECT DISTINCT {column} FROM coach_cloze
            WHERE user_id=?1 AND language=?2 AND thread_id=?3 {answered}
            AND {column} IN (SELECT value FROM json_each(?4))"
        ))?;
        let found = stmt
            .query_map(
                params![
                    self.user,
                    self.language,
                    self.thread,
                    json!(keys).to_string()
                ],
                |r| r.get::<_, String>(0),
            )?
            .collect::<Result<HashSet<_>, _>>()?;
        Ok(json!(
            keys.iter().map(|k| found.contains(k)).collect::<Vec<_>>()
        ))
    }
}
