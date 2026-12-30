//! Private, per-launch review and textbook operations for authenticated request frames.
//! Paths and time come from this host. Ordinary log lines cannot select a writer.
use crate::{OWNER, catalog};
use lexdistill_storage::desktop::{
    Error, Review,
    catalog::PrepareError,
    progress::StudyRequest,
    textbooks::{ChapterRequest, Checkpoint, ImportQuery, LessonCommit},
};
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

const MAX_FRAME: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    id: String,
    expires: i64,
    input: PipeRequest,
}

// Preserve the original review frame. Each input rejects unknown fields.
#[derive(Deserialize)]
#[serde(untagged)]
enum PipeRequest {
    Review(Review),
    Chapter(ChapterRequest),
    Lesson(LessonCommit),
    Checkpoint(Checkpoint),
    Textbook(ImportQuery),
    Study(StudyRequest),
}

fn error_code(error: Error) -> &'static str {
    match error {
        Error::NotFound => "missing",
        Error::Stale => "stale",
        Error::Invalid => "invalid",
        Error::Database(_) => "database",
    }
}

pub fn handle(path: &Path, line: &str, key: &str) -> Option<String> {
    if line.len() > MAX_FRAME {
        return None;
    }
    let (token, body) = line.strip_prefix("@review ")?.split_once(' ')?;
    if token != key {
        return None;
    }
    let Frame { id, expires, input } = serde_json::from_str(body).ok()?;
    if line.len() > 8192
        && !matches!(
            input,
            PipeRequest::Checkpoint(_)
                | PipeRequest::Lesson(_)
                | PipeRequest::Study(
                    StudyRequest::StudyRecord { .. }
                        | StudyRequest::StudyAssess { .. }
                        | StudyRequest::StudyCards { .. }
                        | StudyRequest::StudyCurriculum { .. }
                        | StudyRequest::StudyAgent { .. }
                        | StudyRequest::StudyGrading { .. }
                        | StudyRequest::StudyGenerationTasks { .. }
                        | StudyRequest::StudyImportJobs { .. }
                        | StudyRequest::StudyDirectory { .. }
                        | StudyRequest::StudyPrinted { .. }
                        | StudyRequest::StudyDictionary { .. }
                )
        )
    {
        return None;
    }
    uuid::Uuid::parse_str(&id).ok()?;
    let now = crate::now().ok()?;
    // Leave enough time for the bounded SQLite busy wait. An expired frame
    // must not start a second write after a client has refreshed its state.
    let result = if expires < now + 1600 || expires > now + 5000 {
        json!({"id":id,"error":"database"})
    } else {
        match input {
            PipeRequest::Review(review) => match catalog()
                .map_err(|_| PrepareError::Catalog)
                .and_then(|c| c.review_grade(path, OWNER, &review, now))
            {
                Ok(state) => json!({"id":id,"state":state}),
                Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                Err(_) => json!({"id":id,"error":"database"}),
            },
            PipeRequest::Study(request) => match catalog()
                .map_err(|_| PrepareError::Catalog)
                .and_then(|c| c.study_request(path, OWNER, request, now))
            {
                Ok(data) => json!({"id":id,"study":data}),
                Err(PrepareError::BankAnswer) => json!({"id":id,"study":{"error":"bank"}}),
                Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                Err(_) => json!({"id":id,"error":"database"}),
            },
            PipeRequest::Textbook(request) => match catalog()
                .map_err(|_| PrepareError::Catalog)
                .and_then(|c| c.textbook_import_read(path, OWNER, request, now))
            {
                Ok(data) => json!({"id":id,"textbook":data}),
                Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                Err(_) => json!({"id":id,"error":"database"}),
            },
            PipeRequest::Checkpoint(request) => match catalog()
                .map_err(|_| PrepareError::Catalog)
                .and_then(|c| {
                    c.textbook_checkpoint(path, OWNER, request, &format!("import_{id}"), now)
                }) {
                Ok(data) => json!({"id":id,"checkpoint":data}),
                Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                Err(PrepareError::Checkpoint(code)) => json!({"id":id,"checkpoint":{"error":code}}),
                Err(PrepareError::Outline(_)) => {
                    json!({"id":id,"checkpoint":{"error":"E_TOC_SLOT_CONFLICT"}})
                }
                Err(_) => json!({"id":id,"error":"database"}),
            },
            PipeRequest::Lesson(request) => {
                let user = request.user_id.clone();
                let task = request.task_id.clone();
                let attempt = request.attempt_id.clone();
                match catalog()
                    .map_err(|_| PrepareError::Catalog)
                    .and_then(|c| c.commit_textbook_lesson(path, OWNER, request, now))
                {
                    Ok(receipt) => json!({"id":id,"lesson":{
                        "userId":user,"taskId":task,"attemptId":attempt,"receipt":receipt
                    }}),
                    Err(PrepareError::Lesson(code)) => json!({"id":id,"lesson":{"error":code}}),
                    Err(PrepareError::Sql(_) | PrepareError::Storage(Error::Database(_))) => {
                        json!({"id":id,"lesson":{"error":"E_LESSON_ROLLBACK"}})
                    }
                    Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                    Err(_) => json!({"id":id,"error":"database"}),
                }
            }
            PipeRequest::Chapter(request) => match catalog()
                .map_err(|_| PrepareError::Catalog)
                .and_then(|c| c.change_chapter_request(path, OWNER, request, now))
            {
                Ok(state) => json!({"id":id,"chapter":state}),
                Err(PrepareError::Storage(error)) => json!({"id":id,"error":error_code(error)}),
                Err(_) => json!({"id":id,"error":"database"}),
            },
        }
    };
    let line = format!("@review {result}\n");
    if result.get("study").is_some() && line.len() > MAX_FRAME {
        // A card or dictionary mutation can already be committed here. A missing receipt
        // must never look like an input rejection that is safe to resubmit.
        let error = if matches!(
            result["study"]["operation"].as_str(),
            Some("studyCards" | "studyDictionary" | "studyGrading" | "studyPrinted")
        ) {
            "database"
        } else {
            "invalid"
        };
        return Some(format!("@review {}\n", json!({"id":id,"error":error})));
    }
    if result.get("textbook").is_some() && line.len() > MAX_FRAME {
        let failure = json!({"id":id,"textbook":{"error":"tooLarge"}});
        return Some(format!("@review {failure}\n"));
    }
    Some(line)
}
