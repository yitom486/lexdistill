//! Only the supervising Gateway may commit a staged model attempt. The
//! conditional receipt, content, search index and manifest share one transaction.
mod assets;

use super::{Catalog, Error, PrepareError, inspection::chapter_counts, timestamp};
use crate::desktop::changed;
use assets::Change;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LessonCommit {
    pub user_id: String,
    pub task_id: String,
    pub attempt_id: String,
    document_id: String,
    chapter_id: String,
    changes: Vec<Change>,
}

struct Chapter<'a> {
    db: &'a Connection,
    user: &'a str,
    doc: &'a str,
    chapter: &'a str,
    language: &'a str,
    now: &'a str,
}

impl Catalog {
    pub fn commit_textbook_lesson(
        &self,
        path: &Path,
        owner: &str,
        mut input: LessonCommit,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let doc = &input.document_id;
        let chapter = &input.chapter_id;
        if input.user_id != owner
            || [doc, chapter, &input.task_id, &input.attempt_id]
                .iter()
                .any(|s| s.trim().is_empty())
        {
            return Err(Error::Invalid.into());
        }
        // Validate the whole batch before holding the write lock.
        for change in &mut input.changes {
            change.validate(self)?;
        }
        let now = timestamp(ms)?;
        self.checked_transaction(path, owner, |tx| {
            let (language, raw) = tx
                .query_row(
                    "SELECT language,chapters_json FROM documents WHERE id=?1 AND user_id=?2
                 AND source_kind='user_import' AND chapters_json IS NOT NULL",
                    params![doc, owner],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?
                .ok_or(Error::NotFound)?;
            let mut manifest = self.evidence.parse("chapterManifest", raw)?;
            let chapters = manifest.as_array_mut().ok_or(Error::Invalid)?;
            let mut matches = chapters.iter_mut().filter(|item| item["id"] == *chapter);
            let item = matches.next().ok_or(Error::Stale)?;
            if matches.next().is_some() {
                return Err(Error::Stale.into());
            }

            // Taking a settled, abandoned, previously committed, or reassigned
            // attempt would duplicate the effects of an earlier dispatch.
            let claimed = tx.execute(
                "UPDATE textbook_chapter_requests SET state='committed',updated_at=?5
                 WHERE document_id=?1 AND chapter_id=?2 AND task_id=?3 AND attempt_id=?4
                   AND state='pending' AND attempts>0 AND EXISTS(
                     SELECT 1 FROM document_imports WHERE id=?3 AND user_id=?6
                     AND document_id=?1 AND source_kind='pdf' AND status='processing')",
                params![doc, chapter, input.task_id, input.attempt_id, now, owner],
            )?;
            if claimed != 1 {
                return Err(Error::Stale.into());
            }

            let scope = Chapter {
                db: tx,
                user: owner,
                doc,
                chapter,
                language: &language,
                now: &now,
            };
            for change in &input.changes {
                scope.apply(change)?;
            }
            let stats = scope.stats()?;
            scope.rebuild_search()?;
            item["status"] = json!("ready");
            let ready = chapters.iter().all(|c| c["status"] == "ready");
            changed(tx.execute(
                "UPDATE documents SET chapters_json=?3,updated_at=?4 WHERE id=?1 AND user_id=?2",
                params![doc, owner, manifest.to_string(), now],
            )?)?;
            Ok(json!({
                "documentId": doc, "lessonId": chapter, "stats": stats, "allLessonsReady": ready
            }))
        })
    }
}

impl Chapter<'_> {
    fn stats(&self) -> Result<Value, PrepareError> {
        let counts = chapter_counts(self.db, self.doc)?
            .remove(self.chapter)
            .unwrap_or_default();
        if counts.lines + counts.vocab + counts.grammar + counts.exercises == 0 {
            let material = self
                .db
                .query_row(
                    "SELECT text FROM textbook_materials WHERE document_id=?1 AND chapter_id=?2",
                    params![self.doc, self.chapter],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            if material.is_none_or(|s| s.trim().is_empty()) {
                return Err(PrepareError::Lesson("E_CONTENT_MISSING"));
            }
        }
        Ok(
            json!({"vocabCount":counts.vocab,"grammarCount":counts.grammar,
            "exerciseCount":counts.exercises,"hasPassage":counts.lines>0}),
        )
    }

    fn rebuild_search(&self) -> Result<(), PrepareError> {
        self.db
            .execute("DELETE FROM textbook_fts WHERE document_id=?1", [self.doc])?;
        self.db.execute(
            "INSERT INTO textbook_fts(surface,reading,gloss,document_id,lesson_id,kind,ref)
             SELECT g.word,g.reading,v.meaning,v.document_id,v.chapter_id,'vocab',v.id
             FROM textbook_vocabulary v JOIN global_vocabulary g ON g.id=v.vocabulary_id
             WHERE v.document_id=?1 AND g.user_id=?2 AND g.language=?3",
            params![self.doc, self.user, self.language],
        )?;
        self.db.execute(
            "INSERT INTO textbook_fts(ja,zh,document_id,lesson_id,kind,ref)
             SELECT text,translation,document_id,chapter_id,'line',id FROM textbook_articles WHERE document_id=?1
             UNION ALL SELECT text,translation,document_id,chapter_id,'line',id FROM textbook_sentences WHERE document_id=?1",
            [self.doc],
        )?;
        Ok(())
    }
}
