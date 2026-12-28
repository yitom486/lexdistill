//! Save a frozen chapter question, answer and quiz evidence in one immediate transaction.
use super::{Catalog, Error, grading, timestamp};
use crate::desktop::{cards::Language, changed, evidence::hash, vocabulary_card::trimmed};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Submission {
    request_id: String,
    chapter_id: String,
    language: Language,
    // A stale-view check only. Scoring always uses the question read inside the transaction.
    exercise: Value,
    answer: Value,
    previous_attempt_id: Option<String>,
    time_spent_ms: Option<u32>,
}

fn parse(raw: String) -> Result<Value, Error> {
    serde_json::from_str(&raw).map_err(|_| Error::Invalid)
}

// Verify the persisted pair, including replays. A graded answer alone is not a saved quiz.
fn has_score(db: &Connection, id: &str) -> Result<bool, Error> {
    Ok(db.prepare(
        "SELECT 1 FROM practice_item_attempts a
         JOIN practice_plan_runs r ON r.id=a.run_id
         JOIN quiz_attempts q ON q.source_attempt_id=a.id
         WHERE a.id=? AND r.status='COMPLETED' AND a.grading_run_id IS NULL
           AND a.grading_error_code IS NULL AND a.graded_at IS NOT NULL
           AND q.user_id=r.user_id AND q.language=r.language AND q.question_id=a.item_id
           AND q.document_id=json_extract(a.question_snapshot_json,'$.documentId')
           AND q.chapter_id=a.block_id AND q.submission_kind=a.submission_kind
           AND q.user_answer=a.user_answer AND q.time_spent_ms=coalesce(a.time_spent_ms,0)
           AND q.score=json_extract(a.grading_result_json,'$.score')
           AND q.max_score=100 AND q.is_correct=(q.score=q.max_score)
           AND q.difficulty_tier IS json_extract(a.question_snapshot_json,'$.exercise.difficultyTier')"
    )?.exists([id])?)
}

pub(super) fn current_exercise(
    db: &Connection,
    user: &str,
    language: Language,
    doc: &str,
    chapter: &str,
    item: &str,
) -> Result<(String, Value), Error> {
    let mut stmt = db.prepare(
        "SELECT d.source_fingerprint, json_extract(c.value,'$.title'),
            e.type,e.prompt,e.source,e.difficulty_tier,e.difficulty_reason,e.answer_json,
            e.options_json,e.left_json,e.right_json,e.explanation,e.grading_notes,e.printed_key_json
            FROM documents d JOIN textbook_exercise_items e ON e.document_id=d.id
            JOIN json_each(d.chapters_json) c ON json_extract(c.value,'$.id')=e.chapter_id
            WHERE d.user_id=?1 AND d.id=?2 AND d.language=?3 AND e.chapter_id=?4 AND e.id=?5",
    )?;
    let mut rows = stmt.query(params![user, doc, language.code(), chapter, item])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let optional = |i: usize| row.get::<_, Option<String>>(i);
    let title: String = row.get(1)?;
    let mut exercise = json!({"id":item,"type":row.get::<_,String>(2)?,"prompt":row.get::<_,String>(3)?,
            "source":row.get::<_,String>(4)?,"difficultyTier":row.get::<_,Option<i32>>(5)?,"difficultyReason":optional(6)?});
    for (i, field) in ["answer", "options", "left", "right"].iter().enumerate() {
        if let Some(raw) = optional(7 + i)? {
            exercise[field] = parse(raw)?;
        }
    }
    for (i, field) in ["explanation", "gradingNotes"].iter().enumerate() {
        if let Some(value) = optional(11 + i)?.filter(|s| !s.is_empty()) {
            exercise[field] = json!(value);
        }
    }

    if exercise["type"] == "FILL_BLANK"
        && exercise["source"] == "TEXTBOOK"
        && let Some(fingerprint) = optional(0)?.filter(|s| !s.is_empty())
    {
        exercise["printedKey"] = match optional(13)? {
            Some(raw) => {
                let key = parse(raw)?;
                if key["fingerprint"] != fingerprint {
                    return Err(Error::Stale);
                }
                key
            }
            None => Value::Null,
        };
    }
    if rows.next()?.is_some() {
        return Err(Error::Stale);
    }
    Ok((title, exercise))
}

impl Submission {
    fn snapshot(&self, db: &Connection, user: &str, doc: &str, item: &str) -> Result<Value, Error> {
        let (title, exercise) =
            current_exercise(db, user, self.language, doc, &self.chapter_id, item)?;
        if exercise.get("printedKey") == Some(&Value::Null) || exercise != self.exercise {
            return Err(Error::Stale);
        }
        let rubric = if exercise.get("printedKey").is_some() {
            "printed-slots-v1"
        } else {
            "textbook-grade-v1"
        };
        let mut knowledge = db.prepare(
            "SELECT title,explanation FROM textbook_knowledge WHERE document_id=? AND chapter_id=?",
        )?;
        let knowledge = knowledge
            .query_map(params![doc, self.chapter_id], |r| {
                Ok(json!({
                    "title": r.get::<_, String>(0)?,
                    "explanation": r.get::<_, String>(1)?,
                }))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({
            "documentId": doc, "chapterId": self.chapter_id, "chapterTitle": title,
            "exercise": exercise, "knowledge": knowledge, "language": self.language,
            "rubricVersion": rubric,
        }))
    }

    fn run(
        &self,
        db: &Connection,
        user: &str,
        doc: &str,
        item: &str,
        now: &str,
    ) -> Result<(String, i64), Error> {
        if let Some(previous) = &self.previous_attempt_id {
            // A concurrent revision cannot silently become a second child of an older answer.
            let (run, number): (String, i64) = db.query_row(
                "SELECT a.run_id,a.attempt_no
                FROM practice_item_attempts a JOIN practice_plan_runs r ON r.id=a.run_id
                WHERE a.id=?1 AND r.user_id=?2 AND r.language=?3 AND a.block_id=?4 AND a.item_id=?5
                AND a.status IN ('GRADED','GRADING_FAILED')
                AND json_extract(a.question_snapshot_json,'$.documentId')=?6
                AND json_extract(a.question_snapshot_json,'$.chapterId')=a.block_id
                AND json_extract(a.question_snapshot_json,'$.exercise.id')=a.item_id
                AND NOT EXISTS (SELECT 1 FROM practice_item_attempts newer
                    WHERE newer.run_id=a.run_id AND newer.item_id=a.item_id AND newer.attempt_no>a.attempt_no)",
                params![previous, user, self.language.code(), self.chapter_id, item, doc],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
                .optional()?.ok_or(Error::Stale)?;
            if !(1..i64::from(u32::MAX)).contains(&number) {
                return Err(Error::Invalid);
            }
            Ok((run, number + 1))
        } else {
            let run = db.query_row(
                "INSERT INTO practice_plan_runs(id,user_id,language,blocks_json,status,started_at,created_at)
                VALUES('prun_'||lower(hex(randomblob(16))),?1,?2,'[]','IN_PROGRESS',?3,?3) RETURNING id",
                params![user, self.language.code(), now],
                |r| r.get(0),
            )?;
            Ok((run, 1))
        }
    }

    pub(super) fn submit(
        &self,
        catalog: &Catalog,
        db: &Connection,
        user: &str,
        doc: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        let item = self.exercise["id"].as_str().ok_or(Error::Invalid)?;
        if self.chapter_id.trim().is_empty()
            || item.trim().is_empty()
            || !matches!(
                self.exercise["type"].as_str(),
                Some("CHOICE" | "MULTI_CHOICE" | "ORDERING" | "MATCHING" | "FILL_BLANK")
            )
        {
            return Err(Error::Invalid);
        }
        catalog
            .evidence
            .validate("textbookRequestId", &json!(self.request_id))?;
        catalog.evidence.validate("textbookAnswer", &self.answer)?;
        let mut answer = self.answer.clone();
        let clean = |v: &mut Value| {
            if let Some(s) = v.as_str() {
                *v = json!(trimmed(s));
            }
        };
        if let Some(list) = answer.as_array_mut() {
            list.iter_mut().for_each(clean);
        } else {
            clean(&mut answer);
        }
        // Match Gateway's JSON tuple and attempt ID so a lost reply can be retried across modes.
        let id = format!("patt_{}", hash([user, &self.request_id])?);
        let kind = if self.previous_attempt_id.is_some() {
            "REVISION"
        } else {
            "INDEPENDENT"
        };
        let language = self.language.code();
        if !db
            .prepare("SELECT 1 FROM practice_item_attempts WHERE id=?")?
            .exists([&id])?
        {
            let now = timestamp(ms)?;
            let snapshot = self.snapshot(db, user, doc, item)?;
            catalog.evidence.validate("textbookSnapshot", &snapshot)?;
            let grade = grading::grade(&snapshot["exercise"], &answer)?;
            let score = grade["score"].as_i64().ok_or(Error::Invalid)?;
            let (run, number) = self.run(db, user, doc, item, &now)?;
            let raw = answer.to_string();
            changed(db.execute("INSERT INTO practice_item_attempts(id,run_id,block_id,item_id,status,user_answer,
                grading_result_json,time_spent_ms,submitted_at,graded_at,attempt_no,previous_attempt_id,submission_kind,question_snapshot_json)
                VALUES(?1,?2,?3,?4,'GRADED',?5,?6,?7,?8,?8,?9,?10,?11,?12)",
                params![id,run,self.chapter_id,item,raw,grade.to_string(),self.time_spent_ms,now,number,
                    self.previous_attempt_id,kind,snapshot.to_string()])?)?;
            changed(db.execute("INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,
                time_spent_ms,tested_skill_id,created_at,source_attempt_id,document_id,chapter_id,difficulty_tier,max_score,submission_kind)
                VALUES('qatt_'||lower(hex(randomblob(16))),?1,?2,?3,?4,?5,?6,?7,'',?8,?9,?10,?11,?12,100,?13)",
                params![user,language,item,raw,score==100,score,self.time_spent_ms.unwrap_or_default(),now,id,
                    doc,self.chapter_id,snapshot["exercise"]["difficultyTier"].as_i64(),kind])?)?;
            changed(db.execute("UPDATE practice_plan_runs SET status='COMPLETED',completed_at=? WHERE id=? AND user_id=?",
                params![now,run,user])?)?;
        }
        let row = catalog
            .textbook_attempts(db, user, doc, &self.chapter_id, Some(&id))?
            .pop()
            .ok_or(Error::Stale)?;
        if row["status"] != "GRADED"
            || row["grading"].is_null()
            || !row["model"].is_null()
            || row["snapshot"]["language"] != language
            || row["snapshot"]["exercise"] != self.exercise
            || row["answer"] != answer
            || row["submissionKind"] != kind
            || row["previousAttemptId"] != json!(self.previous_attempt_id)
            || row["timeSpentMs"] != json!(self.time_spent_ms)
            || !has_score(db, &id)?
        {
            return Err(Error::Stale);
        }
        Ok(json!({"requestId":self.request_id,"attempt":row}))
    }
}
