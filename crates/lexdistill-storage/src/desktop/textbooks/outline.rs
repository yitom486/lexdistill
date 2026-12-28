//! Commit a confirmed outline only. This operation never runs a model or erases assets.
mod checkpoints;
mod directory;
mod pipeline;
pub use directory::Directory;
mod plan;
pub use checkpoints::Checkpoint;
pub use pipeline::ImportJobs;

use super::{Catalog, PrepareError, timestamp};
use crate::desktop::{cards::Language, changed};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Outline {
    pub file_path: String,
    pub trace_id: Option<String>,
    #[serde(skip)]
    pub expected_updated_at: Option<String>,
    document_id: Option<String>,
    language: Language,
    title: String,
    toc_entries: Vec<Entry>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    id: String,
    title: String,
    level: String,
    start_page: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
}

impl Entry {
    fn is_lesson(&self) -> bool {
        matches!(self.level.as_str(), "lesson" | "session")
    }
}
fn invalid() -> PrepareError {
    PrepareError::Outline("目录编号、层级或物理页码无效，请核对目录。")
}
const WRONG_FILE: PrepareError = PrepareError::Outline("所选文件与已检测的教材不符，请重新检测。");
const CONFLICT: PrepareError =
    PrepareError::Outline("新目录与已保存章节冲突，请保留原章节及其内容。");

fn protect(
    db: &Connection,
    id: &str,
    previous: &[Value],
    next: &[Value],
) -> Result<(), PrepareError> {
    let mut query=db.prepare(
        "SELECT chapter_id FROM textbook_materials WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_articles WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_sentences WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_knowledge WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_vocabulary WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_exercise_items WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_chapter_requests WHERE document_id=?1 AND state='committed'")?;
    let saved = query
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<Result<std::collections::HashSet<_>, _>>()?;
    let chapters = next
        .iter()
        .filter_map(|c| Some((c["id"].as_str()?, c)))
        .collect::<HashMap<_, _>>();
    for old in previous {
        let key = old["id"].as_str().ok_or_else(invalid)?;
        if old["status"] == "ready" || saved.contains(key) {
            let new = chapters.get(key).ok_or(CONFLICT)?;
            if new["title"] != old["title"] && new["startPage"] != old["startPage"] {
                return Err(CONFLICT);
            }
        }
    }
    Ok(())
}

impl Catalog {
    /// The diagnostic store has its own lifetime. Never reopen the learning
    /// transaction or create a missing telemetry database to repair an event.
    pub fn record_outline(
        &self,
        path: &Path,
        user: &str,
        trace: &str,
        receipt: &Value,
        ms: i64,
    ) -> Result<(), PrepareError> {
        if user.trim().is_empty()
            || trace.trim().is_empty()
            || !std::fs::symlink_metadata(path)?.is_file()
        {
            return Err(invalid());
        }
        self.evidence.validate("savedOutline", receipt)?;
        let id = receipt["documentId"].as_str().ok_or_else(invalid)?;
        let mut summary = receipt.clone();
        let mut entries = summary
            .as_object_mut()
            .and_then(|m| m.remove("entries"))
            .ok_or_else(invalid)?;
        for (i, e) in entries
            .as_array_mut()
            .ok_or_else(invalid)?
            .iter_mut()
            .enumerate()
        {
            e["sortOrder"] = json!(i + 1);
        }
        let detail = json!({"entries":entries,"receipt":summary}).to_string();
        let db = crate::desktop::writer(path)?;
        // Only suppress a replay of the most recent confirmation, not a later revert.
        db.execute(
            "INSERT INTO otel_timeline_events(user_id,trace_id,document_id,category,name,occurred_at,detail_json)
             SELECT ?1,?2,?3,'directory','confirmed_saved',?4,?5
             WHERE ?5 IS NOT (SELECT detail_json FROM otel_timeline_events
                WHERE user_id=?1 AND trace_id=?2 AND document_id=?3 AND category='directory'
                  AND name='confirmed_saved' ORDER BY sequence DESC LIMIT 1)",
            params![user,trace,id,timestamp(ms)?,detail],
        )?;
        Ok(())
    }

    /// The PDF fingerprint, new ID, owner and clock come from the host, never the renderer.
    pub fn save_outline(
        &self,
        path: &Path,
        user: &str,
        hash: &str,
        new_id: &str,
        input: &Outline,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let title = input.title.trim();
        if title.is_empty()
            || input.file_path.trim().is_empty()
            || input
                .trace_id
                .as_deref()
                .is_some_and(|s| s.trim().is_empty())
            || new_id.trim().is_empty()
            || !super::inspection::valid_hash(hash)
        {
            return Err(invalid());
        }
        let now = timestamp(ms)?;
        self.checked_transaction(path, user, |tx| {
            let matched = self.find_pdf(tx, user, hash)?;
            let found = matched.as_ref().map(|book| book.id.as_str());
            if input.document_id.as_deref().is_some_and(|expected| Some(expected) != found) {
                return Err(WRONG_FILE);
            }
            let id = found.unwrap_or(new_id);
            let language = input.language.code();
            let previous = match found {
                Some(_) => self.outline_base(tx, user, id, language)?,
                None => json!([]),
            };
            let old = previous.as_array().ok_or_else(invalid)?;
            let planned = plan::plan(input.toc_entries.clone(), old)?;
            let total = planned.chapters.len();
            let chapters = Value::Array(planned.chapters);
            self.evidence.validate("chapterManifest", &chapters).map_err(|_|invalid())?;
            let result = json!({
                "documentId":id, "title":title, "lessonCount":planned.lessons, "totalEntries":total,
                "minPage":planned.min, "maxPage":planned.max, "entries":planned.entries
            });
            self.evidence.validate("savedOutline", &result)?;
            if let Some(book) = &matched {
                // A lost response may be retried even after the first write changed the version.
                if previous == chapters && book.title == title {
                    return Ok(result);
                }
                if input.document_id.is_none() || input.expected_updated_at.as_deref() != Some(book.updated_at.as_str()) {
                    return Err(PrepareError::Outline("教材已在其他操作中更新，请重新检测后再确认目录。"));
                }
                protect(tx, id, old, chapters.as_array().ok_or_else(invalid)?)?;
                changed(tx.execute(
                    "UPDATE documents SET title=?1,chapters_json=?2,updated_at=?3
                     WHERE id=?4 AND user_id=?5 AND source_fingerprint=?6",
                    params![title,chapters.to_string(),now,id,user,hash],
                )?)?;
            } else {
                changed(tx.execute(
                    "INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,
                        source_fingerprint,created_at,updated_at) VALUES(?1,?2,?3,?4,'user_import','',?5,?6,?7,?7)",
                    params![id,user,title,language,chapters.to_string(),hash,now],
                )?)?;
            }
            Ok(result)
        })
    }

    fn outline_base(
        &self,
        db: &Connection,
        user: &str,
        id: &str,
        language: &str,
    ) -> Result<Value, PrepareError> {
        let (owner, lang, source, raw): (String, String, String, Option<String>) = db.query_row(
            "SELECT user_id,language,source_kind,chapters_json FROM documents WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        if owner != user || source == "curriculum_textbook" {
            return Err(PrepareError::Outline("只能修改本人导入的教材。"));
        }
        if lang != language {
            return Err(PrepareError::Outline(
                "教材语种与已保存内容不同，请先核对语种。",
            ));
        }
        if db.query_row("SELECT EXISTS(SELECT 1 FROM textbook_chapter_requests WHERE document_id=?1 AND state='pending')",[id],|r|r.get::<_,bool>(0))? {
            return Err(PrepareError::Outline("本教材有待确认的模型请求，可能已经计费，请先核对请求。"))
        }
        let raw = raw.filter(|s| !s.is_empty()).ok_or(PrepareError::Outline(
            "旧版教材包含原始课文，不能直接覆盖目录。",
        ))?;
        Ok(self.evidence.parse("chapterManifest", raw)?)
    }
}
