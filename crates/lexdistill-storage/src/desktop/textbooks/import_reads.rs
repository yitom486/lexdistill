//! Read-only import and study operations on the private gateway connection.
use super::{Catalog, Error, PrepareError, chapter_snapshot, details, inspection};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ImportQuery {
    CoachRead {
        user_id: String,
        language: String,
        thread_id: String,
        query: super::coach::Query,
    },
    StudySearch {
        user_id: String,
        filter: super::study_search::Filter,
        mode: super::study_search::Mode,
        query: String,
    },
    ReadingPosition {
        user_id: String,
        document_id: String,
    },
    StudyCatalog {
        user_id: String,
        language: Option<String>,
        source_kind: Option<String>,
        document_id: Option<String>,
        limit: i64,
        offset: i64,
    },
    StudySlice {
        user_id: String,
        document_id: String,
        language: Option<String>,
        start: i64,
        end: i64,
    },
    StudyAnnotations {
        user_id: String,
        document_id: String,
        language: Option<String>,
        limit: i64,
        offset: i64,
    },
    QuizQuestions {
        user_id: String,
        document_id: String,
        chapter_id: String,
        count: u8,
    },
    RequireDocument {
        user_id: String,
        document_id: String,
    },
    PreviewChapter {
        user_id: String,
        document_id: String,
        chapter_id: String,
    },
    FindPdf {
        user_id: String,
        fingerprint: String,
    },
    InspectPdf {
        user_id: String,
        fingerprint: String,
    },
    AssetStats {
        user_id: String,
        document_id: String,
    },
    PendingChapters {
        user_id: String,
        document_id: String,
    },
    LessonSlots {
        user_id: String,
        document_id: String,
    },
    ReadChapter {
        user_id: String,
        document_id: String,
        chapter_id: String,
    },
}

impl Catalog {
    pub fn textbook_import_read(
        &self,
        path: &Path,
        owner: &str,
        query: ImportQuery,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let (user, target) = match &query {
            ImportQuery::CoachRead {
                user_id, thread_id, ..
            } => (user_id, thread_id),
            ImportQuery::StudySearch { user_id, .. } => (user_id, user_id),
            ImportQuery::StudyCatalog {
                user_id,
                document_id,
                ..
            } => (user_id, document_id.as_ref().unwrap_or(user_id)),
            ImportQuery::ReadingPosition {
                user_id,
                document_id,
            }
            | ImportQuery::StudySlice {
                user_id,
                document_id,
                ..
            }
            | ImportQuery::StudyAnnotations {
                user_id,
                document_id,
                ..
            }
            | ImportQuery::QuizQuestions {
                user_id,
                document_id,
                ..
            }
            | ImportQuery::AssetStats {
                user_id,
                document_id,
            }
            | ImportQuery::RequireDocument {
                user_id,
                document_id,
            }
            | ImportQuery::PendingChapters {
                user_id,
                document_id,
            }
            | ImportQuery::LessonSlots {
                user_id,
                document_id,
            }
            | ImportQuery::PreviewChapter {
                user_id,
                document_id,
                ..
            }
            | ImportQuery::ReadChapter {
                user_id,
                document_id,
                ..
            } => (user_id, document_id),
            ImportQuery::FindPdf {
                user_id,
                fingerprint,
            }
            | ImportQuery::InspectPdf {
                user_id,
                fingerprint,
            } => (user_id, fingerprint),
        };
        if owner.trim().is_empty() || owner != user || target.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.checked_read(path, |tx| {
            let data = match &query {
                ImportQuery::CoachRead {
                    language,
                    thread_id,
                    query,
                    ..
                } => query.read(tx, user, language, thread_id, ms)?,
                ImportQuery::StudySearch {
                    filter,
                    mode,
                    query,
                    ..
                } => filter.read(tx, user, *mode, query)?,
                ImportQuery::ReadingPosition { .. } => {
                    super::writes::position(tx, user, target.trim())?
                }
                ImportQuery::StudyCatalog {
                    language,
                    source_kind,
                    document_id,
                    limit,
                    offset,
                    ..
                } => super::study::catalog(
                    tx,
                    user,
                    language.as_deref(),
                    source_kind.as_deref(),
                    document_id.as_deref(),
                    *limit,
                    *offset,
                )?,
                ImportQuery::StudySlice {
                    language,
                    start,
                    end,
                    ..
                } => super::study::slice(tx, user, target, language.as_deref(), *start, *end)?,
                ImportQuery::StudyAnnotations {
                    language,
                    limit,
                    offset,
                    ..
                } => super::study::annotations(
                    tx,
                    user,
                    target,
                    language.as_deref(),
                    *limit,
                    *offset,
                )?,
                ImportQuery::QuizQuestions {
                    chapter_id, count, ..
                } => super::lesson_quiz::questions(self, tx, user, target, chapter_id, *count)?,
                ImportQuery::RequireDocument {
                    document_id: id, ..
                } => {
                    details::require_owned(tx, user, id)?;
                    json!({"documentId":id})
                }
                ImportQuery::PreviewChapter {
                    document_id,
                    chapter_id,
                    ..
                } => chapter_snapshot(tx, user, document_id, chapter_id, ms)?,
                ImportQuery::FindPdf { fingerprint, .. } => {
                    let id = self.find_pdf(tx, user, fingerprint)?.map(|book| book.id);
                    json!({"fingerprint":fingerprint,"documentId":id})
                }
                ImportQuery::InspectPdf { fingerprint, .. } => {
                    let report = self.match_pdf(tx, user, fingerprint)?;
                    json!({"fingerprint":fingerprint,"report":report})
                }
                ImportQuery::AssetStats {
                    document_id: id, ..
                } => {
                    let manifest: Option<String> = tx
                        .query_row(
                            "SELECT chapters_json FROM documents WHERE id=?1 AND
                    (user_id=?2 OR source_kind='curriculum_textbook')",
                            params![id, user],
                            |r| r.get(0),
                        )
                        .optional()?
                        .ok_or(Error::NotFound)?;
                    let chapters = match manifest.filter(|s| !s.is_empty()) {
                        Some(raw) => self.evidence.parse("chapterManifest", raw)?,
                        None => json!([]),
                    };
                    inspection::asset_stats(tx, id, chapters.as_array().ok_or(Error::Invalid)?)?
                }
                ImportQuery::PendingChapters {
                    document_id: id, ..
                } => self.pending_chapters(tx, user, id)?,
                ImportQuery::LessonSlots {
                    document_id: id, ..
                } => details::slots(tx, user, id)?,
                ImportQuery::ReadChapter {
                    document_id: id,
                    chapter_id,
                    ..
                } => {
                    let snapshot = chapter_snapshot(tx, user, id, chapter_id, ms)?;
                    if snapshot["document"]["kind"] != "stored" {
                        return Err(Error::Invalid.into());
                    }
                    snapshot
                }
            };
            Ok(json!({"userId":owner,"data":data}))
        })
    }
}
