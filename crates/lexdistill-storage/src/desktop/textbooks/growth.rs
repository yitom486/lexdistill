//! Read attempts and grading provenance in the same snapshot. Match the learner-core
//! grouping order (most recent first), with oldest-first days inside each group.
use super::{Catalog, Error};
use crate::desktop::millis;
use indexmap::IndexMap;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn parse(raw: String) -> Result<Value, Error> {
    serde_json::from_str(&raw).map_err(|_| Error::Invalid)
}

impl Catalog {
    pub(super) fn growth(
        &self,
        db: &Connection,
        user: &str,
        doc: &str,
        chapter: &str,
    ) -> Result<Value, Error> {
        let history = self.textbook_attempts(db, user, doc, chapter, None)?;
        let summary = summarize(&history)?;
        Ok(json!({"documentId":doc,"chapterId":chapter,"history":history,"summary":summary}))
    }

    pub(super) fn textbook_attempts(
        &self,
        db: &Connection,
        user: &str,
        doc: &str,
        chapter: &str,
        attempt_id: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        if doc.trim().is_empty() || chapter.trim().is_empty() {
            return Err(Error::Invalid);
        }
        // History belongs to the owner even if the current edition no longer lists the item.
        let language: String = db
            .query_row(
                "SELECT language FROM documents WHERE user_id=? AND id=?",
                params![user, doc],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut stmt=db.prepare("SELECT a.id,a.item_id,a.attempt_no,a.previous_attempt_id,a.submission_kind,
            a.status,a.user_answer,a.question_snapshot_json,a.grading_result_json,a.grading_error_code,
            a.submitted_at,a.graded_at,a.time_spent_ms,g.model,g.adapter,g.user_id,g.action,
            a.grading_run_id,g.status,g.prompt_version
            FROM practice_item_attempts a JOIN practice_plan_runs r ON r.id=a.run_id
            LEFT JOIN ai_artifact_runs g ON g.id=a.grading_run_id
            WHERE r.user_id=?1 AND r.language=?2 AND a.block_id=?3 AND a.question_snapshot_json IS NOT NULL
              AND (?4 IS NULL OR a.id=?4)
            ORDER BY a.submitted_at DESC")?;
        let mut rows = stmt.query(params![user, language, chapter, attempt_id])?;
        let mut history = Vec::new();
        while let Some(row) = rows.next()? {
            let snapshot = parse(row.get(7)?)?;
            // Ordinary practice items and other books can reuse the same block ID.
            if snapshot["documentId"] != doc || snapshot["chapterId"] != chapter {
                continue;
            }
            let item: String = row.get(1)?;
            let elapsed: Option<i64> = row.get(12)?;
            let submitted: String = row.get(10)?;
            let optional = |i: usize| row.get::<_, Option<String>>(i);
            let status: String = row.get(5)?;
            // A claimed grade has no audit until settlement. Once graded, a missing
            // audit must not fold a model score into the automatic-grading group.
            if status == "GRADED"
                && optional(17)?.is_some()
                && (optional(18)?.as_deref() != Some("completed")
                    || optional(19)?.as_deref() != snapshot["rubricVersion"].as_str())
            {
                return Err(Error::Invalid);
            }
            if snapshot["language"] != language
                || snapshot["exercise"]["id"] != item
                || elapsed.is_some_and(|time| time < 0)
                || millis(&submitted).is_none()
                || optional(15)?.is_some_and(|owner| owner != user)
                || optional(16)?.is_some_and(|action| action != "textbook.grade")
            {
                return Err(Error::Invalid);
            }
            let answer = parse(row.get(6)?)?;
            let grading = optional(8)?.map(parse).transpose()?;
            let attempt = json!({"id":row.get::<_,String>(0)?,"itemId":item,
                "attemptNo":row.get::<_,u32>(2)?,"previousAttemptId":optional(3)?,
                "submissionKind":row.get::<_,String>(4)?,"status":status,
                "answer":answer,"snapshot":snapshot,"grading":grading,"gradingErrorCode":optional(9)?,
                "model":optional(13)?,"adapter":optional(14)?,"rubricVersion":snapshot["rubricVersion"],
                "submittedAt":submitted,"gradedAt":optional(11)?,"timeSpentMs":elapsed,
                "temporary":false});
            self.evidence.validate("textbookAttempt", &attempt)?;
            history.push(attempt);
        }
        Ok(history)
    }
}

#[derive(Default)]
struct Stats<'a> {
    samples: usize,
    sum: f64,
    full: usize,
    timed: usize,
    duration: f64,
    days: BTreeMap<&'a str, (usize, f64)>,
    title: &'a str,
}

fn summarize(history: &[Value]) -> Result<Value, Error> {
    let mut groups = IndexMap::new();
    let (mut independent, mut revisions) = (0, 0);
    for row in history {
        if row["status"] != "GRADED" || row["grading"].is_null() {
            continue;
        }
        let snapshot = &row["snapshot"];
        let exercise = &snapshot["exercise"];
        let key = [
            &snapshot["chapterId"],
            &exercise["type"],
            &exercise["difficultyTier"],
            &row["submissionKind"],
            &row["model"],
            &row["adapter"],
            &row["rubricVersion"],
        ];
        if row["submissionKind"] == "REVISION" {
            revisions += 1;
        } else {
            independent += 1;
        }
        let stats = groups.entry(key).or_insert(Stats {
            title: snapshot["chapterTitle"].as_str().ok_or(Error::Invalid)?,
            ..Stats::default()
        });
        let score = row["grading"]["score"].as_f64().ok_or(Error::Invalid)?;
        stats.samples += 1;
        stats.sum += score;
        stats.full += usize::from(score == 100.0);
        if let Some(time) = row["timeSpentMs"].as_f64() {
            stats.timed += 1;
            stats.duration += time;
        }
        let date = row["submittedAt"]
            .as_str()
            .and_then(|s| s.get(..10))
            .ok_or(Error::Invalid)?;
        let day = stats.days.entry(date).or_default();
        day.0 += 1;
        day.1 += score;
    }
    let mut summaries = Vec::with_capacity(groups.len());
    for ([chapter, kind, tier, submission, model, adapter, rubric], stats) in groups {
        let timeline: Vec<_> = stats.days.into_iter().map(|(date, (samples, total))| {
            json!({"date": date, "samples": samples, "averageScore": total / samples as f64})
        }).collect();
        let average_time_spent_ms = if stats.timed == 0 {
            None
        } else {
            Some(stats.duration / stats.timed as f64)
        };
        summaries.push(json!({
            "chapterId": chapter, "chapterTitle": stats.title, "type": kind, "difficultyTier": tier,
            "submissionKind": submission, "model": model, "adapter": adapter, "rubricVersion": rubric,
            "samples": stats.samples, "averageScore": stats.sum / stats.samples as f64,
            "fullMarkRate": stats.full as f64 / stats.samples as f64,
            "averageTimeSpentMs": average_time_spent_ms,
            "timeline": timeline
        }));
    }
    Ok(
        json!({"independentAttempts":independent,"revisionAttempts":revisions,
        "ungradedAttempts":history.len()-independent-revisions,"groups":summaries}),
    )
}
