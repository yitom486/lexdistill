//! Shared cutting plan and job receipts. File bytes, prompts and model events stay with
//! the scheduler. Only directory indices and completed stage identities cross this boundary.
use super::*;
use crate::desktop::Error;
use rusqlite::OptionalExtension;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ImportJobs {
    Plan {
        document_id: String,
        language: Language,
        toc_entries: Vec<Entry>,
    },
    Access {
        intent: Intent,
        job_id: String,
        document_id: String,
        owner: String,
        status: Status,
        lesson_ids: Vec<String>,
        saved: Vec<String>,
        failed: Vec<String>,
        finished: bool,
    },
}
#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Intent {
    Read,
    Watch,
    Cancel,
}
#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Running,
    Failed,
    Done,
    Cancelled,
}

fn unique_in(ids: &[String], allowed: &HashSet<&String>) -> bool {
    let mut seen = HashSet::new();
    ids.iter().all(|id| allowed.contains(id) && seen.insert(id))
}

impl Catalog {
    pub(in crate::desktop) fn import_jobs(
        &self,
        path: &Path,
        user: &str,
        request: ImportJobs,
        _now: i64,
    ) -> Result<Value, PrepareError> {
        let data = match request {
            ImportJobs::Plan {
                document_id,
                language,
                toc_entries,
            } => {
                if document_id.trim().is_empty() {
                    return Err(Error::Invalid.into());
                }
                let db = self.checked_reader(path)?;
                let existing = db
                    .query_row(
                        "SELECT user_id,language,source_kind FROM documents WHERE id=?",
                        [&document_id],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                            ))
                        },
                    )
                    .optional()?;
                if existing.is_some_and(|(owner, lang, source)| {
                    owner != user || lang != language.code() || source != "user_import"
                }) {
                    return Err(Error::NotFound.into());
                }
                let (entries, tasks) =
                    plan::prepare(toc_entries, &[]).map_err(|_| Error::Invalid)?;
                let ends = entries.iter().map(|e| e.end_page).collect::<Vec<_>>();
                json!({"kind":"plan","documentId":document_id,"language":language,"tasks":tasks,"ends":ends})
            }
            ImportJobs::Access {
                intent,
                job_id,
                document_id,
                owner,
                status,
                lesson_ids,
                saved,
                failed,
                finished,
            } => {
                if owner != user || job_id.trim().is_empty() || document_id.trim().is_empty() {
                    return Err(Error::NotFound.into());
                }
                let allowed = lesson_ids.iter().collect::<HashSet<_>>();
                let completed = saved.len() + failed.len();
                let successful = saved.len();
                let total = allowed.len();
                let mut settled = saved;
                settled.extend(failed);
                if total == 0
                    || total != lesson_ids.len()
                    || !unique_in(&settled, &allowed)
                    || (status == Status::Running) == finished
                    || (status == Status::Done && successful != total)
                {
                    return Err(Error::Invalid.into());
                }
                json!({"kind":"access","jobId":job_id,"documentId":document_id,"intent":intent,"status":status,
          "totalLessons":total,"doneLessons":completed,"successfulLessons":successful,"abort":intent==Intent::Cancel&&status==Status::Running})
            }
        };
        Ok(json!({"operation":"studyImportJobs","userId":user,"data":data}))
    }
}
