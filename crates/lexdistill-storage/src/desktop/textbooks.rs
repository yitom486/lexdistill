//! Read the manifest and its learning assets from one SQLite snapshot.
//! The document model projects both desktop and Gateway rows to the same AST.
mod coach;
mod details;
pub use details::AnnotationCursor;
pub(super) mod exposures;
mod grading;
mod growth;
mod import_reads;
pub use import_reads::ImportQuery;
mod imports;
mod inspection;
mod lesson;
pub use lesson::LessonCommit;
mod lesson_quiz;
mod requests;
pub use requests::ChapterRequest;
mod outline;
pub use imports::ImportRead;
pub use outline::{Checkpoint, Directory, ImportJobs, Outline};
mod text_import;
#[cfg(feature = "epub")]
pub use text_import::EpubImport;
pub use text_import::TextImport;
#[cfg(feature = "documents")]
pub use text_import::{DocumentImport, PdfFailure};
mod printed;
pub use printed::Printed;
mod reading;
mod shelf;
mod study;
mod study_search;
pub use shelf::ShelfView;
mod submission;
mod writes;
pub use writes::Write;

use super::{
    Error,
    catalog::{Catalog, PrepareError},
    timestamp,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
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
pub enum Request {
    Books,
    Shelf {
        #[serde(default)]
        view: ShelfView,
    },
    ShelfTitles {
        language: super::cards::Language,
    },
    ShelfDirectory {
        document_id: String,
    },
    ReadLesson {
        document_id: String,
        node_id: String,
    },
    LessonStats {
        document_id: String,
    },
    Book {
        document_id: String,
    },
    ImportProgress {
        document_id: String,
    },
    Pending {
        document_id: String,
    },
    Growth {
        document_id: String,
        chapter_id: String,
    },
    Chapter {
        document_id: String,
        node_id: String,
    },
    Slots {
        document_id: String,
    },
    AnnotationCount {
        document_id: String,
    },
    AnnotationPage {
        document_id: String,
        before: Option<AnnotationCursor>,
    },
    Annotations {
        document_id: String,
    },
    Position {
        document_id: String,
    },
}

impl Catalog {
    pub fn textbook_read(
        &self,
        path: &Path,
        user: &str,
        request: Request,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        if user.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.checked_read(path, |tx| {
            let data = match request {
                Request::Growth {
                    document_id,
                    chapter_id,
                } => self.growth(tx, user, &document_id, &chapter_id)?,
                Request::ImportProgress { document_id } => {
                    details::import_progress(tx, user, &document_id)?
                }
                Request::Pending { document_id } => {
                    self.pending_chapters(tx, user, &document_id)?
                }
                Request::Books => shelf::books(tx, user, None)?,
                Request::Shelf { view } => self.shelf(tx, user, view, None)?,
                Request::ShelfTitles { language } => shelf::titles(tx, user, language.code())?,
                Request::ShelfDirectory { document_id } => {
                    self.shelf(tx, user, ShelfView::Library, Some(&document_id))?
                }
                Request::Book { document_id } => shelf::books(tx, user, Some(&document_id))?,
                Request::ReadLesson {
                    document_id,
                    node_id,
                } => reading::lesson(tx, user, &document_id, &node_id)?,
                Request::LessonStats { document_id } => reading::stats(tx, user, &document_id)?,
                Request::Chapter {
                    document_id,
                    node_id,
                } => chapter_snapshot(tx, user, &document_id, &node_id, ms)?,
                Request::Slots { document_id } => details::slots(tx, user, &document_id)?,
                Request::AnnotationCount { document_id } => {
                    details::annotation_count(tx, user, &document_id)?
                }
                Request::AnnotationPage {
                    document_id,
                    before,
                } => details::annotation_page(tx, user, &document_id, before)?,
                Request::Annotations { document_id } => {
                    details::annotations(tx, user, &document_id)?
                }
                Request::Position { document_id } => {
                    let id = document_id.trim();
                    if id.is_empty() {
                        return Err(Error::Invalid.into());
                    }
                    writes::position(tx, user, id)?
                }
            };
            Ok(data)
        })
    }
}

// Legacy books keep the chapter vocabulary in the AST, newer books in relational rows.
fn chapter_snapshot(
    tx: &Connection,
    user: &str,
    document_id: &str,
    node_id: &str,
    ms: i64,
) -> Result<Value, PrepareError> {
    // Saved import results are private even if a book appears in the public list.
    let mut stmt = tx.prepare(
        "SELECT id,title,language,source_fingerprint,chapters_json,
                    CASE WHEN coalesce(chapters_json,'')='' THEN ast_json END FROM documents
                    WHERE user_id=?1 AND id=?2",
    )?;
    let mut rows = stmt.query(params![user, document_id])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let Snapshot { book, counts } = checked_chapter(tx, row, node_id)?;
    Ok(json!({"document":book,"nodeId":node_id,"readAt":timestamp(ms)?,"counts":counts}))
}

fn checked_chapter(
    tx: &Connection,
    row: &Row<'_>,
    node_id: &str,
) -> Result<Snapshot, PrepareError> {
    let Snapshot { book, counts } = document(tx, row, Some(node_id))?.ok_or(Error::Invalid)?;
    let document_id: String = row.get(0)?;
    if book["kind"] == "stored" {
        // The owner/language join excludes broken dictionary links. Never report
        // the resulting partial chapter as complete to a preview or editor.
        let words: i64 = tx.query_row(
            "SELECT count(*) FROM textbook_vocabulary WHERE document_id=?1 AND chapter_id=?2",
            params![document_id, node_id],
            |r| r.get(0),
        )?;
        if counts["vocabularies"] != words {
            return Err(Error::Invalid.into());
        }
    }
    Ok(Snapshot { book, counts })
}

fn visible_lesson(
    db: &Connection,
    user: &str,
    doc: &str,
    lesson: &str,
) -> Result<(String, Option<String>), Error> {
    db.query_row("SELECT d.language, CASE WHEN coalesce(d.chapters_json,'')='' THEN lesson.value END
        FROM documents d, json_each(
          CASE WHEN coalesce(d.chapters_json,'')='' THEN json_extract(d.ast_json,'$.lessons') ELSE d.chapters_json END
        ) AS lesson WHERE d.id=?1 AND (d.user_id=?2 OR d.source_kind='curriculum_textbook')
          AND json_extract(lesson.value,'$.id')=?3",
        params![doc,user,lesson],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::NotFound)
}

struct Snapshot {
    book: Value,
    counts: Value,
}

fn document(db: &Connection, row: &Row<'_>, node: Option<&str>) -> Result<Option<Snapshot>, Error> {
    let id: String = row.get(0)?;
    let manifest = row
        .get_ref(4)?
        .as_str_or_null()
        .map_err(|_| Error::Invalid)?;
    let Some(raw) = manifest.filter(|s| !s.is_empty()) else {
        let legacy: Option<String> = row.get(5)?;
        let Some(ast) = legacy.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
            return Ok(None);
        };
        let Some(lessons) = ast["lessons"].as_array() else {
            return Ok(None);
        };
        if let Some(key) = node
            && !lessons.iter().any(|l| l["id"] == key)
        {
            return Err(Error::NotFound);
        }
        return Ok(Some(Snapshot {
            book: json!({"id":id,"kind":"legacy","ast":ast}),
            counts: Value::Null,
        }));
    };
    let chapters: Vec<Value> = match node {
        Some(key) => vec![reading::selected(
            serde_json::from_str(raw).map_err(|_| Error::Invalid)?,
            key,
        )?],
        None => serde_json::from_str(raw).map_err(|_| Error::Invalid)?,
    };
    let fetch = |select: &str, ordered: bool| -> Result<Vec<Value>, Error> {
        // A nullable OR predicate prevents SQLite from seeking directly to a
        // chapter in the (document_id, chapter_id, ord) indexes.
        let scope = if node.is_some() {
            " AND src.chapter_id=?2"
        } else {
            ""
        };
        let order = if ordered { " ORDER BY src.ord" } else { "" };
        let sql = format!("{select} WHERE src.document_id=?1{scope}{order}");
        let mut stmt = db.prepare_cached(&sql)?;
        let mut rows = if let Some(key) = node {
            stmt.query([id.as_str(), key])?
        } else {
            stmt.query([id.as_str()])?
        };
        let mut items = vec![];
        while let Some(record) = rows.next()? {
            let raw: String = record.get(0)?;
            items.push(serde_json::from_str(&raw).map_err(|_| Error::Invalid)?);
        }
        Ok(items)
    };
    let vocabulary=fetch("SELECT json_object('local',json_object('id',src.id,'chapterId',src.chapter_id,
        'meaning',src.meaning,'partOfSpeech',src.part_of_speech,'pitch',src.pitch,'explanation',src.explanation,
        'usageNotes',src.usage_notes,'contextNote',src.context_note,'source',src.source,'examplesJson',src.examples_json),
        'global',json_object('id',g.id,'word',g.word,'reading',g.reading,'jlptLevel',g.jlpt_level))
        FROM textbook_vocabulary src JOIN global_vocabulary g ON g.id=src.vocabulary_id
        JOIN documents d ON d.id=src.document_id AND g.user_id=d.user_id AND g.language=d.language", true)?;
    let grammar=fetch("SELECT json_object('id',id,'chapterId',chapter_id,'kind',kind,'title',title,
        'explanation',explanation,'source',source,'connection',connection,'aiExplanation',ai_explanation,'examplesJson',examples_json)
        FROM textbook_knowledge src", true)?;
    let articles = fetch(
        "SELECT json_object('id',id,'chapterId',chapter_id,'title',title,'text',text,
        'translation',translation,'source',source) FROM textbook_articles src",
        true,
    )?;
    let sentences = fetch(
        "SELECT json_object('id',id,'chapterId',chapter_id,'text',text,'translation',translation,
        'explanation',explanation,'speaker',speaker,'source',source) FROM textbook_sentences src",
        true,
    )?;
    let exercises=fetch("SELECT json_object('id',id,'chapterId',chapter_id,'type',type,'prompt',prompt,
        'optionsJson',options_json,'leftJson',left_json,'rightJson',right_json,'answerJson',answer_json,
        'difficultyTier',difficulty_tier,'difficultyReason',difficulty_reason,'explanation',explanation,
        'gradingNotes',grading_notes,'source',source,'printedKeyJson',printed_key_json)
        FROM textbook_exercise_items src", true)?;
    let materials = fetch(
        "SELECT json_object('chapterId',chapter_id,'text',text)
        FROM textbook_materials src",
        false,
    )?;
    let counts = json!({"lines":articles.len()+sentences.len(),"vocabularies":vocabulary.len(),
        "knowledgePoints":grammar.len(),"exercises":exercises.len()});
    Ok(Some(Snapshot {
        counts,
        book: json!({"kind":"stored","id":id,"title":row.get::<_,String>(1)?,"language":row.get::<_,String>(2)?,
        "sourceFingerprint":row.get::<_,Option<String>>(3)?,"chapters":chapters,"vocabulary":vocabulary,
        "grammar":grammar,"articles":articles,"sentences":sentences,"exercises":exercises,"materials":materials}),
    }))
}
