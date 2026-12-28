use super::{Draft, decode};
use crate::desktop::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    changed,
    collected_term::limited,
    millis, timestamp,
    vocabulary_card::trimmed,
};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Proposal {
    language: Language,
    headword: String,
    reading: Option<String>,
    meanings: Vec<String>,
    part_of_speech: Option<String>,
    source: String,
    source_ref: Option<String>,
    selection_context_id: Option<String>,
    kind: Option<String>,
    card_type: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Patch {
    headword: Option<String>,
    reading: Option<String>,
    meanings: Option<Vec<String>>,
    part_of_speech: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Edit,
    Dismiss,
    Accept,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftChange {
    action: Action,
    patch: Option<Patch>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    draft_id: String,
    language: Language,
    expected_updated_at: String,
    action: Action,
    patch: Option<Patch>,
}

fn clean(s: &str, limit: usize) -> Result<String, Error> {
    let value = limited(trimmed(s), limit);
    if value.contains('\u{1}') {
        return Err(Error::Invalid);
    }
    Ok(value)
}

fn meanings(values: Vec<String>) -> Result<Vec<String>, Error> {
    let values: Vec<_> = values
        .iter()
        .map(|v| trimmed(v))
        .filter(|v| !v.is_empty())
        .take(12)
        .map(str::to_owned)
        .collect();
    if values.is_empty() {
        return Err(Error::Invalid);
    }
    Ok(values)
}

fn load(tx: &Transaction<'_>, user: &str, lang: Language, id: &str) -> Result<Draft, Error> {
    tx.query_row(
        "SELECT * FROM card_drafts WHERE id=?1 AND user_id=?2 AND language=?3",
        params![id, user, lang.code()],
        |row| decode(row, user, lang),
    )
    .optional()?
    .ok_or(Error::NotFound)
}

fn duplicate(
    tx: &Transaction<'_>,
    user: &str,
    lang: Language,
    key: &str,
    source_ref: &str,
    exclude: &str,
) -> Result<bool, Error> {
    Ok(tx
        .prepare(
            "SELECT 1 FROM card_drafts WHERE user_id=?1 AND language=?2 AND status='pending'
        AND term_key=?3 AND coalesce(source_ref,'')=?4 AND id<>?5",
        )?
        .exists(params![user, lang.code(), key, source_ref, exclude])?)
}

fn key(word: &str, reading: &str) -> String {
    format!("{}\u{1}{}", trimmed(word), trimmed(reading))
}

fn head(value: &str, kind: &str) -> Result<String, Error> {
    let s = clean(value, if kind == "sentence" { 500 } else { 64 })?;
    if s.is_empty() {
        return Err(Error::Invalid);
    }
    Ok(s)
}

impl Proposal {
    fn insert(self, tx: &Transaction<'_>, user: &str, now: &str) -> Result<Option<Draft>, Error> {
        let kind = self.kind.as_deref().unwrap_or("word");
        let card_type = self.card_type.as_deref().unwrap_or(if kind == "word" {
            "VOCABULARY"
        } else {
            "SENTENCE"
        });
        if !matches!(kind, "word" | "sentence")
            || !matches!(self.source.as_str(), "ai-enrich" | "import" | "agent")
            || !matches!(
                card_type,
                "VOCABULARY" | "SENTENCE" | "GRAMMAR" | "CONFUSION_PAIR"
            )
        {
            return Err(Error::Invalid);
        }
        let front = head(&self.headword, kind)?;
        let reading = clean(self.reading.as_deref().unwrap_or_default(), 64)?;
        let meanings = meanings(self.meanings)?;
        let source_ref = limited(trimmed(self.source_ref.as_deref().unwrap_or_default()), 256);
        let term_key = key(&front, &reading);
        if duplicate(tx, user, self.language, &term_key, &source_ref, "")? {
            return Ok(None);
        }
        let selection = self.selection_context_id.as_deref().map(trimmed);
        if let Some(id) = selection {
            if id.is_empty() || id.encode_utf16().count() > 64 {
                return Err(Error::Invalid);
            }
            if !tx.prepare("SELECT 1 FROM selection_contexts s
                WHERE s.id=?1 AND s.user_id=?2 AND s.language=?3 AND
                 (s.document_id IS NULL OR EXISTS (SELECT 1 FROM documents d
                  WHERE d.id=s.document_id AND (d.user_id=?2 OR d.source_kind='curriculum_textbook')))")?
                .exists(params![id,user,self.language.code()])? {
                return Err(Error::NotFound);
            }
        }
        let id: String = tx.query_row(
            "INSERT INTO card_drafts(id,user_id,language,term_key,headword,reading,meanings_json,
             part_of_speech,source,source_ref,kind,card_type,status,edited_fields_json,selection_context_id,created_at,updated_at)
             VALUES('cdraft_'||lower(hex(randomblob(16))),?1,?2,?3,?4,NULLIF(?5,''),?6,
             NULLIF(?7,''),?8,NULLIF(?9,''),?10,?11,'pending','[]',?13,?12,?12) RETURNING id",
            params![user,self.language.code(),term_key,front,reading,serde_json::json!(meanings).to_string(),
                self.part_of_speech.as_deref().map(trimmed),self.source,source_ref,kind,card_type,now,selection],
            |row| row.get(0),
        )?;
        Ok(Some(load(tx, user, self.language, &id)?))
    }
}

impl Patch {
    fn apply(self, tx: &Transaction<'_>, d: &mut Draft, now: &str) -> Result<(), Error> {
        let mut any = false;
        let mut touch = |field: &str| {
            any = true;
            if !d.edited_fields.iter().any(|k| k == field) {
                d.edited_fields.push(field.into());
            }
        };
        if let Some(value) = self.headword {
            d.headword = head(&value, d.kind)?;
            touch("headword");
        }
        if let Some(value) = self.reading {
            d.reading = Some(clean(&value, 64)?);
            touch("reading");
        }
        if let Some(value) = self.meanings {
            d.meanings = meanings(value)?;
            touch("meanings");
        }
        if let Some(value) = self.part_of_speech {
            d.part_of_speech = Some(limited(trimmed(&value), 32));
            touch("partOfSpeech");
        }
        if !any || d.meanings.is_empty() {
            return Err(Error::Invalid);
        }
        let term_key = key(&d.headword, d.reading.as_deref().unwrap_or_default());
        if term_key != d.term_key
            && duplicate(
                tx,
                &d.user_id,
                d.language,
                &term_key,
                d.source_ref.as_deref().unwrap_or_default(),
                &d.id,
            )?
        {
            return Err(Error::Stale);
        }
        changed(tx.execute(
            "UPDATE card_drafts SET headword=?1,reading=NULLIF(?2,''),meanings_json=?3,part_of_speech=NULLIF(?4,''),
                edited_fields_json=?5,term_key=?6,updated_at=?7 WHERE id=?8 AND status='pending' AND updated_at=?9",
            params![d.headword,d.reading,serde_json::json!(d.meanings).to_string(),d.part_of_speech,
                serde_json::json!(d.edited_fields).to_string(),term_key,now,d.id,d.updated_at],
        )?)
    }
}

impl Catalog {
    pub fn propose_card_drafts(
        &self,
        path: &Path,
        user: &str,
        drafts: Vec<Proposal>,
        now_ms: i64,
    ) -> Result<Vec<Draft>, PrepareError> {
        if !(1..=50).contains(&drafts.len()) {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path, user, |tx| {
            let now = timestamp(now_ms)?;
            let mut created = Vec::new();
            for proposal in drafts {
                if let Some(draft) = proposal.insert(tx, user, &now)? {
                    created.push(draft);
                }
            }
            Ok(created)
        })
    }

    // Tool and HTTP requests carry only the draft id. Bind it to the owner's
    // current row, then enforce the same version check as the desktop editor.
    pub(in crate::desktop) fn coach_change_draft(
        &self,
        path: &Path,
        user: &str,
        id: &str,
        change: DraftChange,
        now_ms: i64,
    ) -> Result<Draft, PrepareError> {
        let (code, expected_updated_at) = self
            .checked_reader(path)?
            .query_row(
                "SELECT language,updated_at FROM card_drafts WHERE id=?1 AND user_id=?2",
                params![id, user],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let language = Language::parse(&code)?;
        self.change_card_draft(
            path,
            user,
            Change {
                draft_id: id.into(),
                language,
                expected_updated_at,
                action: change.action,
                patch: change.patch,
            },
            now_ms,
        )
    }

    pub fn change_card_draft(
        &self,
        path: &Path,
        user: &str,
        request: Change,
        now_ms: i64,
    ) -> Result<Draft, PrepareError> {
        self.checked_write(path, user, |tx| {
            let mut draft = load(tx, user, request.language, &request.draft_id)?;
            if draft.status != "pending"
                || draft.updated_at != request.expected_updated_at
                || draft.flashcard_id.is_some()
            {
                return Err(Error::Stale);
            }
            // Ensure two edits in one millisecond still have different versions.
            let previous = millis(&draft.updated_at).ok_or(Error::Invalid)?;
            let now = timestamp(now_ms.max(previous + 1))?;
            let (status, card) = match (request.action, request.patch) {
                (Action::Edit, Some(patch)) => {
                    patch.apply(tx, &mut draft, &now)?;
                    ("pending", None)
                }
                (Action::Dismiss, None) => ("dismissed", None),
                (Action::Accept, None) => {
                    ("accepted", Some(super::accept::save(tx, &draft, now_ms)?))
                }
                _ => return Err(Error::Invalid),
            };
            if status != "pending" {
                changed(tx.execute(
                    "UPDATE card_drafts SET status=?1,flashcard_id=?2,updated_at=?3
                     WHERE id=?4 AND status='pending' AND updated_at=?5",
                    params![status, card, now, draft.id, draft.updated_at],
                )?)?;
            }
            let saved = load(tx, user, draft.language, &draft.id)?;
            if saved.status != status || saved.flashcard_id != card || saved.updated_at != now {
                return Err(Error::Invalid);
            }
            Ok(saved)
        })
    }
}
