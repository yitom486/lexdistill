//! Import outline and learner-owned notes never require loading a textbook's full content.
use super::Error;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Chapter<T> {
    id: String,
    title: String,
    order: u64,
    kind: Option<String>,
    // Both keys must exist. Null means an unknown physical page.
    #[serde(deserialize_with = "Option::deserialize")]
    start_page: Option<u64>,
    #[serde(deserialize_with = "Option::deserialize")]
    end_page: Option<u64>,
    status: String,
    toc_entries: Option<T>,
}

pub(super) fn require_owned(db: &Connection, user: &str, id: &str) -> Result<(), Error> {
    if id.trim().is_empty() {
        return Err(Error::Invalid);
    }
    db.query_row(
        "SELECT 1 FROM documents WHERE id=?1 AND user_id=?2",
        params![id, user],
        |_| Ok(()),
    )
    .optional()?
    .ok_or(Error::NotFound)
}

fn owned_manifest(db: &Connection, user: &str, id: &str) -> Result<String, Error> {
    if id.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let raw = db
        .query_row(
            "SELECT coalesce(chapters_json,'[]') FROM documents WHERE id=?1 AND user_id=?2",
            params![id, user],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(raw)
}

fn chapters<T: serde::de::DeserializeOwned>(raw: &str) -> Result<Vec<Chapter<T>>, Error> {
    let chapters: Vec<Chapter<T>> = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    let mut seen = HashSet::new();
    for chapter in &chapters {
        let kind = chapter.kind.as_deref().unwrap_or("lesson");
        if chapter.id.is_empty()
            || !seen.insert(&chapter.id)
            || chapter.title.is_empty()
            || chapter.order == 0
            || !matches!(kind, "lesson" | "section")
            || !matches!(chapter.status.as_str(), "pending" | "ready" | "failed")
            || chapter.start_page == Some(0)
            || chapter.end_page == Some(0)
        {
            return Err(Error::Invalid);
        }
    }
    Ok(chapters)
}

// The confirmed manifest is already one row per extraction task. Avoid loading
// nested outline entries and querying passages just to draw the progress table.
pub(super) fn import_progress(db: &Connection, user: &str, id: &str) -> Result<Value, Error> {
    let raw = owned_manifest(db, user, id)?;
    let tasks: Vec<_> = chapters::<serde::de::IgnoredAny>(&raw)?.into_iter().map(|c|json!({
        "lessonId": c.id, "title": c.title, "startPage": c.start_page, "endPage":c.end_page, "status": c.status
    })).collect();
    Ok(json!({"documentId":id,"tasks":tasks}))
}

pub(super) fn slots(db: &Connection, user: &str, id: &str) -> Result<Value, Error> {
    if id.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let raw: Option<String> = db
        .query_row(
            "SELECT chapters_json FROM documents WHERE id=?1 AND
            (user_id=?2 OR source_kind='curriculum_textbook')",
            params![id, user],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Ok(json!({"documentId":id,"slots":[]}));
    };
    let chapters = chapters::<Vec<Value>>(&raw)?;
    // Only articles and sentences count as passages, including partially imported chapters.
    let mut query = db.prepare(
        "SELECT chapter_id FROM textbook_articles WHERE document_id=?1
         UNION SELECT chapter_id FROM textbook_sentences WHERE document_id=?1",
    )?;
    let passages = query
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<Result<HashSet<_>, _>>()?;
    let mut slots = Vec::with_capacity(chapters.len());
    for chapter in chapters {
        let kind = chapter.kind.as_deref().unwrap_or("lesson");
        let mut item = json!({
            "documentId":id,"lessonId":chapter.id,"lessonNumber":chapter.order,"sortOrder":chapter.order,
            "title":chapter.title,"kind":kind,"parentId":null,"startPage":chapter.start_page,
            "endPage":chapter.end_page,"status":chapter.status,"hasPassage":passages.contains(&chapter.id),
            "hasPreview":false,"hasSummary":false,
        });
        if let Some(entries) = chapter.toc_entries {
            item["tocEntries"] = Value::Array(entries);
        }
        slots.push(item);
    }
    Ok(json!({"documentId":id,"slots":slots}))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationCursor {
    created_at: String,
    id: String,
}

fn check_book(db: &Connection, user: &str, id: &str) -> Result<(), Error> {
    if id.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let visible: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND (user_id=?2 OR source_kind='curriculum_textbook'))",
        params![id,user], |r| r.get(0),
    )?;
    if !visible {
        return Err(Error::NotFound);
    }
    Ok(())
}

pub(super) fn annotation_count(db: &Connection, user: &str, id: &str) -> Result<Value, Error> {
    check_book(db, user, id)?;
    let count: i64 = db.query_row(
        "SELECT count(*) FROM annotations WHERE document_id=?1 AND user_id=?2",
        params![id, user],
        |r| r.get(0),
    )?;
    Ok(json!({"documentId":id, "count":count}))
}

const NOTE_FIELDS: &str = "a.id,a.kind,a.quote,a.note,a.start_offset,a.end_offset,a.page_number,a.created_by,a.flashcard_id,a.created_at";

pub(super) fn annotation_page(
    db: &Connection,
    user: &str,
    id: &str,
    before: Option<AnnotationCursor>,
) -> Result<Value, Error> {
    check_book(db, user, id)?;
    if before
        .as_ref()
        .is_some_and(|c| c.id.trim().is_empty() || c.created_at.trim().is_empty())
    {
        return Err(Error::Invalid);
    }
    // Sort keys only. The lookahead row determines hasMore without reading its note.
    let mut query = db.prepare(&format!(
        "WITH recent AS MATERIALIZED (
            SELECT rowid AS rid,created_at,id FROM annotations
            WHERE document_id=?1 AND user_id=?2 AND (?3 IS NULL OR (created_at,id)<(?3,?4))
            ORDER BY created_at DESC,id DESC LIMIT 31
         )
         SELECT {NOTE_FIELDS}, (SELECT count(*)>30 FROM recent)
         FROM recent r CROSS JOIN annotations a ON a.rowid=r.rid
         ORDER BY r.created_at DESC,r.id DESC LIMIT 30"
    ))?;
    let mut rows = query.query(params![
        id,
        user,
        before.as_ref().map(|c| &c.created_at),
        before.as_ref().map(|c| &c.id)
    ])?;
    let mut items = Vec::new();
    let mut more = false;
    while let Some(row) = rows.next()? {
        more = row.get(10)?;
        items.push(annotation(row, user, id)?);
    }
    Ok(json!({"documentId":id,"before":before,"annotations":items,"hasMore":more}))
}

pub(super) fn annotations(db: &Connection, user: &str, id: &str) -> Result<Value, Error> {
    if id.trim().is_empty() {
        return Err(Error::Invalid);
    }
    Ok(json!({"documentId":id,"annotations":notes(db,user,id,-1,0)?}))
}

pub(super) fn notes(
    db: &Connection,
    user: &str,
    id: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Value>, Error> {
    let mut query = db.prepare(&format!(
        "SELECT {NOTE_FIELDS} FROM annotations a WHERE document_id=?1 AND user_id=?2 ORDER BY created_at DESC, a.rowid LIMIT ?3 OFFSET ?4"
    ))?;
    let mut rows = query.query(params![id, user, limit, offset])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        items.push(annotation(row, user, id)?);
    }
    Ok(items)
}

fn annotation(row: &rusqlite::Row<'_>, user: &str, id: &str) -> Result<Value, Error> {
    let kind: String = row.get(1)?;
    // Match the repository's interpretation of pre-protocol annotation values.
    let kind = match kind.as_str() {
        "VOCAB" | "GRAMMAR" | "EXAM_TRAP" | "PARAPHRASE" => kind.as_str(),
        _ => "KEY_POINT",
    };
    let mut item = json!({"id":row.get::<_,String>(0)?,"documentId":id,"userId":user,
        "kind":kind,"quote":row.get::<_,String>(2)?,"startOffset":row.get::<_,i64>(4)?,
        "endOffset":row.get::<_,i64>(5)?,"createdAt":row.get::<_,String>(9)?,
        "createdBy":if row.get::<_,String>(7)?=="AGENT" {"AGENT"} else {"USER"}
    });
    if let Some(note) = row.get::<_, Option<String>>(3)? {
        item["note"] = Value::String(note);
    }
    if let Some(page) = row.get::<_, Option<i64>>(6)? {
        if page < 1 {
            return Err(Error::Invalid);
        }
        item["pageNumber"] = json!(page);
    }
    if let Some(card) = row.get::<_, Option<String>>(8)? {
        item["flashcardId"] = Value::String(card);
    }
    Ok(item)
}

impl super::Catalog {
    pub(super) fn chapter_titles(
        &self,
        db: &Connection,
        user: &str,
        id: &str,
    ) -> Result<std::collections::HashMap<String, String>, Error> {
        let raw = owned_manifest(db, user, id)?;
        let manifest = self.evidence.parse("chapterManifest", raw)?;
        let mut titles = std::collections::HashMap::new();
        for chapter in manifest.as_array().ok_or(Error::Invalid)? {
            let key = chapter["id"].as_str().ok_or(Error::Invalid)?;
            if titles
                .insert(
                    key.to_owned(),
                    chapter["title"].as_str().ok_or(Error::Invalid)?.to_owned(),
                )
                .is_some()
            {
                return Err(Error::Invalid);
            }
        }
        Ok(titles)
    }

    pub(super) fn pending_chapters(
        &self,
        db: &Connection,
        user: &str,
        id: &str,
    ) -> Result<Value, Error> {
        if id.trim().is_empty() {
            return Err(Error::Invalid);
        }
        // A stale task or a missing attempt must not look like a settled request.
        let mut query = db.prepare(
            "SELECT r.chapter_id,r.task_id,r.attempt_id,r.updated_at,
            EXISTS(SELECT 1 FROM document_imports i WHERE i.id=r.task_id AND i.user_id=?2
                   AND i.document_id=r.document_id)
            FROM textbook_chapter_requests r WHERE r.document_id=?1 AND r.state='pending'
            ORDER BY r.chapter_id",
        )?;
        let mut rows = query.query(params![id, user])?;
        let mut requests = Vec::new();
        while let Some(row) = rows.next()? {
            let chapter: String = row.get(0)?;
            if !row.get::<_, bool>(4)? {
                return Err(Error::Stale);
            }
            requests.push(json!({"chapterId":chapter,"taskId":row.get::<_,String>(1)?,
                "attemptId":row.get::<_,Option<String>>(2)?,"updatedAt":row.get::<_,String>(3)?}));
        }
        if requests.is_empty() {
            require_owned(db, user, id)?;
        } else {
            let titles = self.chapter_titles(db, user, id)?;
            let mut attempts = HashSet::new();
            for request in &mut requests {
                let key = request["chapterId"].as_str().ok_or(Error::Invalid)?;
                request["title"] = json!(titles.get(key).ok_or(Error::Stale)?);
                self.evidence.validate("pendingChapter", request)?;
                if !attempts.insert(request["attemptId"].as_str().ok_or(Error::Invalid)?) {
                    return Err(Error::Invalid);
                }
            }
        }
        Ok(json!({"documentId":id,"requests":requests}))
    }
}
