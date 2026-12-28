//! PDF jobs are owned by the supervising Gateway. All bindings and the task
//! receipt are read or replaced in the same immediate transaction.
use super::super::{Error, inspection::valid_hash, text_import::prefix};
use super::{Catalog, Entry, Language, PrepareError, changed, invalid, plan, protect, timestamp};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    user_id: String,
    document_id: String,
    input_version: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Action {
    OpenTextbookImport(Open),
    FinishTextbookImport(Finish),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    title: String,
    language: Language,
    filename: String,
    source_fingerprint: Option<String>,
    entries: Vec<Entry>,
    chapter_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Finish {
    task_id: String,
    status: String,
    lessons: Option<u32>,
    error: Option<String>,
}

const PENDING: PrepareError = PrepareError::Checkpoint("E_CHAPTER_PENDING");
const RECEIPT: PrepareError = PrepareError::Checkpoint("E_CHAPTER_RECEIPT");

fn read_task(db: &Connection, user: &str, doc: &str, id: &str) -> Result<Value, PrepareError> {
    let row = db
        .query_row(
            "SELECT filename,status,created_at,updated_at,lessons,error FROM document_imports
         WHERE id=?1 AND user_id=?2 AND document_id=?3 AND source_kind='pdf'",
            params![id, user, doc],
            |r| {
                let mut task = json!({"id":id,"userId":user,"documentId":doc,"sourceKind":"pdf",
                "filename":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?,
                "createdAt":r.get::<_,String>(2)?,"updatedAt":r.get::<_,String>(3)?});
                if let Some(n) = r.get::<_, Option<u32>>(4)? {
                    task["lessons"] = json!(n);
                }
                if let Some(e) = r.get::<_, Option<String>>(5)? {
                    task["error"] = json!(e);
                }
                Ok(task)
            },
        )
        .optional()?
        .ok_or(Error::Stale)?;
    Ok(row)
}

#[derive(Default)]
struct Current {
    task: String,
    version: String,
    states: HashMap<String, String>,
}

impl Current {
    fn load(db: &Connection, user: &str, doc: &str) -> Result<Self, PrepareError> {
        let mut current = Self::default();
        let mut query = db.prepare(
            "SELECT chapter_id,task_id,input_version,state,attempt_id,attempts
            FROM textbook_chapter_requests WHERE document_id=?1",
        )?;
        let mut rows = query.query([doc])?;
        while let Some(row) = rows.next()? {
            let task: String = row.get(1)?;
            let version: String = row.get(2)?;
            let state: String = row.get(3)?;
            if task.trim().is_empty() || !valid_hash(&version) {
                return Err(Error::Stale.into());
            }
            if current.states.is_empty() {
                current.task = task;
                current.version = version;
            } else if current.task != task || current.version != version {
                return Err(Error::Stale.into());
            }
            if state == "committed"
                && (row
                    .get::<_, Option<String>>(4)?
                    .is_none_or(|s| s.trim().is_empty())
                    || row.get::<_, u32>(5)? == 0)
            {
                return Err(RECEIPT);
            }
            current.states.insert(row.get(0)?, state);
        }
        // Missing bindings must never reset an in-flight job's attempt budget.
        let orphan: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM document_imports WHERE document_id=?1
             AND user_id=?2 AND source_kind='pdf' AND status='processing' AND id<>?3)",
            params![doc, user, current.task],
            |r| r.get(0),
        )?;
        if orphan {
            return Err(Error::Stale.into());
        }
        Ok(current)
    }

    // Check committed receipts even when a different input would supersede
    // this job. A missing saved chapter cannot be fixed by resetting its request.
    fn committed(&self, chapters: &[Value]) -> Result<Vec<String>, PrepareError> {
        let mut committed = vec![];
        for chapter in chapters {
            let id = chapter["id"].as_str().ok_or_else(invalid)?;
            if self.states.get(id).is_some_and(|s| s == "committed") {
                if chapter["status"] != "ready" {
                    return Err(RECEIPT);
                }
                committed.push(id.to_owned());
            }
        }
        if committed.len() != self.states.values().filter(|s| *s == "committed").count() {
            return Err(RECEIPT);
        }
        Ok(committed)
    }

    fn verify_scope(&self, chapters: &[Value], done: bool) -> Result<(), PrepareError> {
        if chapters.is_empty() || chapters.len() != self.states.len() {
            return Err(Error::Stale.into());
        }
        let mut seen = std::collections::HashSet::new();
        for chapter in chapters {
            let id = chapter["id"].as_str().ok_or_else(invalid)?;
            if !seen.insert(id) {
                return Err(Error::Stale.into());
            }
            let state = self.states.get(id).ok_or(Error::Stale)?;
            // A ready chapter from an earlier run may have been skipped.
            if done
                && (chapter["status"] != "ready"
                    || !matches!(state.as_str(), "prepared" | "committed"))
            {
                return Err(RECEIPT);
            }
        }
        Ok(())
    }
}

struct Job<'a> {
    db: &'a Connection,
    owner: &'a str,
    doc: &'a str,
    version: &'a str,
    now: &'a str,
    current: Current,
}

impl Catalog {
    pub fn textbook_checkpoint(
        &self,
        path: &Path,
        owner: &str,
        input: Checkpoint,
        new_task_id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let Checkpoint {
            user_id,
            document_id: doc,
            input_version,
            action,
        } = input;
        if user_id != owner || doc.trim().is_empty() || !valid_hash(&input_version) {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(ms)?;
        self.checked_transaction(path, owner, |tx| {
            let job = Job {
                db: tx,
                owner,
                doc: &doc,
                version: &input_version,
                now: &now,
                current: Current::load(tx, owner, &doc)?,
            };
            match action {
                Action::OpenTextbookImport(plan) => job.open(self, plan, new_task_id),
                Action::FinishTextbookImport(result) => job.finish(self, result),
            }
        })
    }
}

impl Job<'_> {
    fn previous(&self, catalog: &Catalog, plan: &Open) -> Result<Value, PrepareError> {
        let existing = self
            .db
            .query_row(
                "SELECT user_id,language,source_kind,source_fingerprint FROM documents WHERE id=?1",
                [self.doc],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((user, language, kind, hash)) = existing else {
            return Ok(json!([]));
        };
        if user != self.owner || kind != "user_import" {
            return Err(Error::NotFound.into());
        }
        if self.current.states.values().any(|s| s == "pending") {
            return Err(PENDING);
        }
        if language != plan.language.code() {
            return Err(PrepareError::Checkpoint("E_TEXTBOOK_LANGUAGE_CONFLICT"));
        }
        if hash.is_some() && plan.source_fingerprint.is_some() && hash != plan.source_fingerprint {
            return Err(PrepareError::Checkpoint("E_SOURCE_FILE_CONFLICT"));
        }
        catalog.outline_base(self.db, self.owner, self.doc, &language)
    }

    fn open(self, catalog: &Catalog, input: Open, id: &str) -> Result<Value, PrepareError> {
        let title = input.title.trim();
        if title.is_empty()
            || input.filename.trim().is_empty()
            || id.trim().is_empty()
            || input
                .source_fingerprint
                .as_deref()
                .is_some_and(|s| !valid_hash(s))
        {
            return Err(Error::Invalid.into());
        }
        let base = self.previous(catalog, &input)?;
        let Self {
            db,
            owner,
            doc,
            version,
            now,
            current,
        } = self;
        let old = base.as_array().ok_or_else(invalid)?;
        let planned = plan::plan(input.entries, old)?;
        if !planned
            .chapters
            .iter()
            .map(|c| c["id"].as_str())
            .eq(input.chapter_ids.iter().map(|id| Some(id.as_str())))
        {
            return Err(invalid());
        }
        protect(db, doc, old, &planned.chapters)?;
        let committed = current.committed(&planned.chapters)?;
        let outline = json!({
            "documentId":doc, "title":title, "lessonCount":planned.lessons,
            "totalEntries":planned.chapters.len(), "minPage":planned.min, "maxPage":planned.max
        });
        let chapters = Value::Array(planned.chapters);
        catalog
            .evidence
            .validate("chapterManifest", &chapters)
            .map_err(|_| invalid())?;
        changed(db.execute(
            "INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,
             source_fingerprint,created_at,updated_at) VALUES(?1,?2,?3,?4,'user_import','',?5,?6,?7,?7)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title,chapters_json=excluded.chapters_json,
             source_fingerprint=coalesce(excluded.source_fingerprint,documents.source_fingerprint),
             updated_at=excluded.updated_at",
            params![doc,owner,title,input.language.code(),chapters.to_string(),input.source_fingerprint,now],
        )?)?;

        if !current.states.is_empty() {
            let task = read_task(db, owner, doc, &current.task)?;
            if task["status"] == "processing" {
                if current.version == version {
                    current.verify_scope(chapters.as_array().ok_or_else(invalid)?, false)?;
                    return Ok(json!({"task":task,"outline":outline,"committed":committed}));
                }
                changed(db.execute(
                    "UPDATE document_imports SET status='failed',error='输入已变化，原任务已停止。',updated_at=?2
                     WHERE id=?1 AND status='processing'",
                    params![current.task, now],
                )?)?;
            }
        }
        changed(db.execute(
            "INSERT INTO document_imports(id,user_id,source_kind,filename,status,document_id,created_at,updated_at)
             VALUES(?1,?2,'pdf',?3,'processing',?4,?5,?5)",
            params![id,owner,prefix(&input.filename,256),doc,now],
        )?)?;
        db.execute(
            "DELETE FROM textbook_chapter_requests WHERE document_id=?1",
            [doc],
        )?;
        let mut insert=db.prepare(
            "INSERT INTO textbook_chapter_requests(document_id,chapter_id,task_id,input_version,state,updated_at)
             VALUES(?1,?2,?3,?4,'prepared',?5)",
        )?;
        for chapter in input.chapter_ids {
            changed(insert.execute(params![doc, chapter, id, version, now])?)?;
        }
        let task = read_task(db, owner, doc, id)?;
        Ok(json!({"task":task,"outline":outline,"committed":[]}))
    }

    fn finish(self, catalog: &Catalog, result: Finish) -> Result<Value, PrepareError> {
        let Self {
            db,
            owner,
            doc,
            version,
            now,
            current,
        } = self;
        let Finish {
            task_id,
            status,
            lessons,
            error,
        } = result;
        if task_id.is_empty() || current.task != task_id || current.version != version {
            return Err(Error::Stale.into());
        }
        let done = status == "done";
        if (!done && status != "failed")
            || (done
                && (error.is_some() || lessons.map(|n| n as usize) != Some(current.states.len())))
        {
            return Err(Error::Invalid.into());
        }
        let raw:String=db.query_row(
            "SELECT chapters_json FROM documents WHERE id=?1 AND user_id=?2 AND source_kind='user_import'",
            params![doc,owner], |r|r.get(0),
        ).optional()?.ok_or(Error::NotFound)?;
        let manifest = catalog.evidence.parse("chapterManifest", raw)?;
        let chapters = manifest.as_array().ok_or_else(invalid)?;
        current.verify_scope(chapters, done)?;
        current.committed(chapters)?;
        if lessons.is_some_and(|n| {
            n as usize > chapters.iter().filter(|c| c["status"] == "ready").count()
        }) {
            return Err(RECEIPT);
        }
        let task = read_task(db, owner, doc, &task_id)?;
        if task["status"] != "processing" {
            if task["status"] == status
                && task["lessons"] == json!(lessons)
                && task["error"] == json!(error)
            {
                return Ok(json!({"task":task}));
            }
            return Err(Error::Stale.into());
        }
        changed(db.execute(
            "UPDATE document_imports SET status=?2,lessons=?3,error=?4,updated_at=?5
             WHERE id=?1 AND status='processing'",
            params![task_id, status, lessons, error, now],
        )?)?;
        Ok(json!({"task":read_task(db,owner,doc,&task_id)?}))
    }
}
