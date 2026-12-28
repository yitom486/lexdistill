//! Desktop writes use the host owner, clock and a checked immediate transaction.
use super::{Catalog, Error, PrepareError, timestamp};
use crate::desktop::{changed, millis};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Write {
    LessonQuiz(super::lesson_quiz::Request),
    SubmitExercise {
        document_id: String,
        input: Box<super::submission::Submission>,
    },
    RecordExposures {
        document_id: String,
        lesson_id: String,
        language: crate::desktop::cards::Language,
        terms: Vec<super::exposures::Term>,
    },
    SavePosition {
        document_id: String,
        expected: Option<String>,
        locator: Locator,
    },
    Annotate {
        document_id: String,
        request_id: String,
        input: Annotation,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Locator {
    lesson_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    view_mode: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Annotation {
    kind: String,
    quote: String,
    note: Option<String>,
    #[serde(default)]
    start_offset: u32,
    #[serde(default)]
    end_offset: u32,
    page_number: Option<u32>,
}

impl Catalog {
    pub fn textbook_write(
        &self,
        path: &Path,
        user: &str,
        request: Write,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        self.checked_write(path, user, |tx| {
            let id = match &request {
                Write::LessonQuiz(quiz) => &quiz.document_id,
                Write::SubmitExercise { document_id, .. }
                | Write::RecordExposures { document_id, .. }
                | Write::SavePosition { document_id, .. }
                | Write::Annotate { document_id, .. } => document_id,
            };
            if id.trim().is_empty() || id.trim() != id || id.encode_utf16().count() > 128 {
                return Err(Error::Invalid);
            }
            match &request {
                Write::LessonQuiz(quiz) => quiz.collect(self,tx,user,ms),
                Write::SubmitExercise { input, .. } => input.submit(self, tx, user, id, ms),
                Write::RecordExposures { lesson_id,language,terms,.. } =>
                    super::exposures::record(tx,user,id,lesson_id,*language,super::exposures::Batch::Offline(terms),ms),
                Write::SavePosition { locator, expected, .. } => {
                    save_position(tx, user, id, locator, expected.as_deref(), ms)
                }
                Write::Annotate { input, request_id, .. } => {
                    let language: Option<String> = tx.query_row(
                        "SELECT language FROM documents WHERE id=?1 AND (user_id=?2 OR source_kind='curriculum_textbook')",
                        params![id, user], |r| r.get(0),
                    ).optional()?;
                    // Shared reading samples follow the reading library's own visibility rules.
                    let language = match language {
                        Some(lang) => lang,
                        None => self.passages(tx, user, None, None, Some(id))?
                            .first().and_then(|row| row["language"].as_str())
                            .ok_or(Error::NotFound)?.to_lowercase(),
                    };
                    input.insert(tx, user, id, &language, request_id, ms)
                }
            }
        })
    }
}

pub(super) fn position(db: &Connection, user: &str, id: &str) -> Result<Value, Error> {
    let stored: Option<(String, String)> = db
        .query_row(
            "SELECT locator,updated_at FROM reading_positions WHERE user_id=?1 AND document_id=?2",
            params![user, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((raw, revision)) = stored else {
        return Ok(json!({"documentId":id,"locator":null}));
    };
    let locator = serde_json::from_str::<Value>(&raw)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    Ok(json!({"documentId":id,"locator":locator,"revision":revision}))
}

fn save_position(
    db: &Connection,
    user: &str,
    id: &str,
    locator: &Locator,
    expected: Option<&str>,
    ms: i64,
) -> Result<Value, Error> {
    if locator.lesson_id.trim().is_empty()
        || locator.page == Some(0)
        || !matches!(
            locator.view_mode.as_deref(),
            None | Some("STRUCTURED" | "PDF_PAGE")
        )
    {
        return Err(Error::Invalid);
    }
    super::visible_lesson(db, user, id, &locator.lesson_id)?;
    let current = position(db, user, id)?;
    let next = json!(locator);
    // A chapter-only update from the navigation list must not erase a more precise cursor.
    if current["locator"] == next
        || (locator.page.is_none()
            && locator.view_mode.is_none()
            && current["locator"]["lessonId"] == locator.lesson_id)
    {
        return Ok(current);
    }
    let revision = current["revision"].as_str();
    if revision != expected {
        return Err(Error::Stale);
    }
    let raw = next.to_string();
    if raw.encode_utf16().count() > 4000 {
        return Err(Error::Invalid);
    }
    let updated = timestamp(
        revision
            .and_then(millis)
            .map_or(ms, |prev| ms.max(prev + 1)),
    )?;
    changed(db.execute(
        "INSERT INTO reading_positions (user_id,document_id,locator,updated_at)
        VALUES (?1,?2,?3,?4) ON CONFLICT(user_id,document_id) DO UPDATE SET
        locator=excluded.locator,updated_at=excluded.updated_at",
        params![user, id, raw, updated],
    )?)?;
    position(db, user, id)
}

// Match the selection contract's UTF-16 limits without splitting supplementary characters.
fn prefix(text: &str, mut units: usize) -> &str {
    for (i, c) in text.char_indices() {
        if c.len_utf16() > units {
            return &text[..i];
        }
        units -= c.len_utf16();
    }
    text
}

impl Annotation {
    fn insert(
        &self,
        db: &Connection,
        user: &str,
        doc: &str,
        language: &str,
        request: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        let surface = prefix(&self.quote, 500).trim();
        let normalized = prefix(self.quote.trim(), 2000);
        if surface.is_empty()
            || request.is_empty()
            || request.len() > 128
            || !request
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || !matches!(language, "ja" | "en" | "ko")
            || !matches!(
                self.kind.as_str(),
                "KEY_POINT" | "VOCAB" | "GRAMMAR" | "EXAM_TRAP" | "PARAPHRASE"
            )
            || self.page_number == Some(0)
            || self.start_offset > self.end_offset
        {
            return Err(Error::Invalid);
        }
        let id = format!("ann_{request}");
        let selection = format!("sel_{request}");
        let now = timestamp(ms)?;
        let note = self.note.as_deref().filter(|s| !s.is_empty());
        let inserted=db.execute("INSERT INTO annotations
            (id,document_id,user_id,kind,quote,note,start_offset,end_offset,page_number,created_by,created_at)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'USER',?10) ON CONFLICT(id) DO NOTHING",
            params![id,doc,user,self.kind,self.quote,note,self.start_offset,self.end_offset,self.page_number,now])?;
        if inserted == 1 {
            changed(db.execute("INSERT INTO selection_contexts
                (id,user_id,language,document_id,surface,normalized_text,start_offset,end_offset,created_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![selection,user,language,doc,surface,normalized,self.start_offset,self.end_offset,now])?)?;
        }
        // Replays must match both original rows, even when two windows use the same request ID.
        let created:String=db.query_row("SELECT a.created_at FROM annotations a
            JOIN selection_contexts s ON s.id=?10 AND s.user_id=a.user_id AND s.document_id=a.document_id
            AND s.language=?11 AND s.surface=?12 AND s.normalized_text=?13
            AND s.start_offset=a.start_offset AND s.end_offset=a.end_offset
            WHERE a.id=?1 AND a.document_id=?2 AND a.user_id=?3 AND a.kind=?4 AND a.quote=?5
            AND a.note IS ?6 AND a.start_offset=?7 AND a.end_offset=?8 AND a.page_number IS ?9
            AND a.created_by='USER'",
            params![id,doc,user,self.kind,self.quote,note,self.start_offset,self.end_offset,self.page_number,
                selection,language,surface,normalized],|r|r.get(0)).optional()?.ok_or(Error::Stale)?;
        let mut result = json!({"id":id,"userId":user,"documentId":doc,"kind":self.kind,"quote":self.quote,
            "startOffset":self.start_offset,"endOffset":self.end_offset,"createdBy":"USER","createdAt":created});
        if let Some(note) = note {
            result["note"] = json!(note);
        }
        if let Some(page) = self.page_number {
            result["pageNumber"] = json!(page);
        }
        Ok(result)
    }
}
