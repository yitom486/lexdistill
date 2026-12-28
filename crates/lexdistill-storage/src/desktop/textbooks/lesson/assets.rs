//! The buffer gives each item its own system ID. Only table names from Kind
//! are interpolated; all document IDs, item IDs and content are SQL parameters.
use super::{Catalog, Chapter, PrepareError};
use crate::desktop::{changed, collected_term::CollectedTerm, vocabulary_card::trimmed};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::Value;

const INVALID: PrepareError = PrepareError::Lesson("E_CONTENT_FORMAT_INVALID");
const STALE: PrepareError = PrepareError::Lesson("E_CONTENT_REF_STALE");
const CONFLICT: PrepareError = PrepareError::Lesson("E_CONTENT_CONFLICT");

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Vocabulary,
    Grammar,
    Articles,
    Sentences,
    Exercises,
    Material,
}

impl Kind {
    fn names(self) -> (&'static str, &'static str) {
        match self {
            Self::Vocabulary => ("vocabulary", "textbook_vocabulary"),
            Self::Grammar => ("grammar", "textbook_knowledge"),
            Self::Articles => ("articles", "textbook_articles"),
            Self::Sentences => ("sentences", "textbook_sentences"),
            Self::Exercises => ("exercises", "textbook_exercise_items"),
            Self::Material => ("material", "textbook_materials"),
        }
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Add,
    Update,
    Delete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    kind: Kind,
    action: Action,
    id: String,
    input: Option<Value>,
}

// JSON Schema does not perform the document model's string transforms.
fn trim(value: &mut Value) {
    match value {
        Value::String(s) => *s = trimmed(s).to_owned(),
        Value::Array(rows) => rows.iter_mut().for_each(trim),
        Value::Object(map) => map.values_mut().for_each(trim),
        _ => {}
    }
}

impl Change {
    pub(super) fn validate(&mut self, catalog: &Catalog) -> Result<(), PrepareError> {
        if self.id.trim().is_empty() {
            return Err(INVALID);
        }
        if self.action == Action::Delete {
            return if self.input.is_none() {
                Ok(())
            } else {
                Err(INVALID)
            };
        }
        let input = self.input.as_mut().ok_or(INVALID)?;
        trim(input);
        catalog
            .evidence
            .validate(self.kind.names().0, input)
            .map_err(|_| INVALID)?;
        if self.kind == Kind::Material {
            return Ok(());
        }
        let [item] = input["items"].as_array().ok_or(INVALID)?.as_slice() else {
            return Err(INVALID);
        };
        if self.kind == Kind::Exercises {
            super::super::grading::validate_import(item).map_err(|_| INVALID)?;
        }
        Ok(())
    }
}

fn encoded(item: &Value, key: &str) -> Option<String> {
    item.get(key).map(Value::to_string)
}

impl Chapter<'_> {
    pub(super) fn apply(&self, change: &Change) -> Result<(), PrepareError> {
        let Change {
            kind,
            action,
            id,
            input,
        } = change;
        let db = self.db;
        let doc = self.doc;
        let chapter = self.chapter;
        if *kind == Kind::Material {
            if let Some(data) = input {
                changed(db.execute(
                    "INSERT INTO textbook_materials(document_id,chapter_id,text,updated_at) VALUES(?1,?2,?3,?4)
                     ON CONFLICT(document_id,chapter_id) DO UPDATE SET text=excluded.text,updated_at=excluded.updated_at",
                    params![doc,chapter,data["text"].as_str().ok_or(INVALID)?,self.now],
                )?)?;
            } else {
                db.execute(
                    "DELETE FROM textbook_materials WHERE document_id=?1 AND chapter_id=?2",
                    params![doc, chapter],
                )?;
            }
            return Ok(());
        }
        let table = kind.names().1;
        let ord: i64 = if *action == Action::Add {
            db.prepare_cached(&format!(
                "SELECT coalesce(max(ord),-1)+1 FROM {table} WHERE document_id=?1 AND chapter_id=?2"
            ))?
            .query_row(params![doc, chapter], |r| r.get(0))?
        } else {
            // Keep the old position on update. Removing a row from another
            // chapter (including by guessing its ID) must fail the whole batch.
            let sql = format!(
                "DELETE FROM {table} WHERE document_id=?1 AND chapter_id=?2 AND id=?3 RETURNING ord"
            );
            let old = db
                .prepare_cached(&sql)?
                .query_row(params![doc, chapter, id], |r| r.get(0))
                .optional()?
                .ok_or(STALE)?;
            if *action == Action::Delete {
                return Ok(());
            }
            old
        };
        let data = input.as_ref().ok_or(INVALID)?;
        let item = &data["items"][0];
        let source = data["source"].as_str().unwrap_or("TEXTBOOK");
        let field = |name: &str| item[name].as_str();
        let examples = || encoded(item, "examples").unwrap_or_else(|| "[]".into());
        let written = match kind {
            Kind::Vocabulary => {
                let term = CollectedTerm {
                    user: self.user,
                    language: self.language,
                    front: field("word").ok_or(INVALID)?,
                    reading: field("reading").unwrap_or(""),
                    meaning: field("meaning").ok_or(INVALID)?,
                };
                let global = term.vocabulary_with_level(db, self.now, field("level"))?;
                db.prepare_cached(
                    "INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning,
                     part_of_speech,pitch,explanation,usage_notes,context_note,examples_json)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING"
                )?.execute(params![
                    id, doc, chapter, ord, global, term.meaning, field("partOfSpeech"),
                    field("pitch"), field("explanation"), field("usage"), field("contextNote"),
                    examples(),
                ])?
            }
            Kind::Grammar => db.prepare_cached(
                "INSERT INTO textbook_knowledge(id,document_id,chapter_id,ord,kind,title,explanation,
                 connection,ai_explanation,examples_json,source) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING"
            )?.execute(params![
                id, doc, chapter, ord, field("kind").unwrap_or("GRAMMAR"), field("title"),
                field("explanation"), field("connection"), field("aiExplanation"),
                examples(), source,
            ])?,
            Kind::Articles => db.prepare_cached(
                "INSERT INTO textbook_articles(id,document_id,chapter_id,ord,title,text,translation,source)
                 VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING"
            )?.execute(params![
                id, doc, chapter, ord, field("title"), field("text"), field("translation"),
                source,
            ])?,
            Kind::Sentences => db.prepare_cached(
                "INSERT INTO textbook_sentences(id,document_id,chapter_id,ord,text,translation,explanation,speaker,source)
                 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING"
            )?.execute(params![
                id, doc, chapter, ord, field("text"), field("translation"),
                field("explanation"), field("speaker"), source,
            ])?,
            Kind::Exercises => db.prepare_cached(
                "INSERT INTO textbook_exercise_items(id,document_id,chapter_id,ord,type,prompt,options_json,left_json,right_json,
                 answer_json,difficulty_tier,difficulty_reason,explanation,grading_notes,source)
                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING"
            )?.execute(params![
                id, doc, chapter, ord, field("type"), field("prompt"),
                encoded(item, "options"), encoded(item, "left"), encoded(item, "right"),
                encoded(item, "answer"), item["difficultyTier"].as_i64().ok_or(INVALID)?,
                field("difficultyReason"), field("explanation"), field("gradingNotes"),
                source,
            ])?,
            Kind::Material => unreachable!(),
        };
        if written != 1 {
            return Err(CONFLICT);
        }
        Ok(())
    }
}
