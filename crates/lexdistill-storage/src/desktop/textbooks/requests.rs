//! Only the supervising Gateway dispatches work or confirms abandonment.
//! There is no WebView command for changing a live chapter request.
use super::{Catalog, Error, PrepareError, timestamp};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChapterRequest {
    user_id: String,
    document_id: String,
    task_id: String,
    chapter_id: String,
    attempt_id: String,
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Pending { max_attempts: u8 },
    Settled {},
    Abandoned { accept_duplicate_cost: bool },
}

impl Catalog {
    pub fn change_chapter_request(
        &self,
        path: &Path,
        owner: &str,
        request: ChapterRequest,
        now_ms: i64,
    ) -> Result<&'static str, PrepareError> {
        let ChapterRequest {
            user_id,
            document_id,
            task_id,
            chapter_id,
            attempt_id,
            change,
        } = request;
        if user_id != owner
            || [&document_id, &task_id, &chapter_id, &attempt_id]
                .iter()
                .any(|s| s.trim().is_empty())
        {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(now_ms)?;
        self.checked_write(path, owner, |tx| {
            if !self.chapter_titles(tx, owner, &document_id)?.contains_key(&chapter_id) {
                return Err(Error::Stale);
            }
            let task: String = tx.query_row(
                "SELECT status FROM document_imports
                 WHERE id=?1 AND user_id=?2 AND document_id=?3 AND source_kind='pdf'",
                params![task_id,owner,document_id], |r| r.get(0)
            ).optional()?.ok_or(Error::Stale)?;
            // Unknown results can outlive the failed job. An already completed job is immutable.
            if task != "processing" && !(task == "failed" && matches!(change, Change::Abandoned { .. })) {
                return Err(Error::Stale);
            }
            let (state, rows) = match change {
                Change::Pending { max_attempts } => {
                    // One initial attempt plus at most five configured model retries.
                    if !(1..=6).contains(&max_attempts) { return Err(Error::Invalid); }
                    ("pending", tx.execute(
                        "UPDATE textbook_chapter_requests SET state='pending',attempt_id=?4,
                         attempts=attempts+1,updated_at=?5 WHERE document_id=?1 AND chapter_id=?2 AND task_id=?3
                         AND attempts>=0 AND attempts<?6 AND attempt_id IS NOT ?4 AND state IN ('prepared','settled')",
                        params![document_id,chapter_id,task_id,attempt_id,now,max_attempts],
                    )?)
                }
                Change::Settled {} | Change::Abandoned { accept_duplicate_cost:true } => {
                    let state = if matches!(change, Change::Settled {}) { "settled" } else { "abandoned" };
                    (state, tx.execute(
                        "UPDATE textbook_chapter_requests SET state=?5,updated_at=?6
                         WHERE document_id=?1 AND chapter_id=?2 AND task_id=?3 AND attempt_id=?4
                         AND state='pending' AND attempts>0",
                        params![document_id,chapter_id,task_id,attempt_id,state,now],
                    )?)
                }
                Change::Abandoned { accept_duplicate_cost:false } => return Err(Error::Invalid),
            };
            if rows != 1 { return Err(Error::Stale); }
            if state == "abandoned" {
                crate::desktop::changed(tx.execute(
                    "UPDATE document_imports SET status='failed',updated_at=?4,
                     error='已放弃未决结果，外部执行和计费状态未知。'
                     WHERE id=?1 AND user_id=?2 AND document_id=?3 AND status IN ('processing','failed')",
                    params![task_id,owner,document_id,now],
                )?)?;
            }
            Ok(state)
        })
    }
}
