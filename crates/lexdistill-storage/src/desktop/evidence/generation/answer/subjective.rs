//! Retain every valid answer. Only exact short answers qualify for local grading.
use super::*;
use crate::desktop::normalized;

pub(super) fn submit(tx: &Transaction<'_>, submission: &Submission<'_>) -> Result<Value, Error> {
    let answer = &submission.item["answer"];
    let kind = text(&answer["type"])?;
    check(matches!(kind, "SHORT_ANSWER" | "TRANSLATION" | "WRITING"))?;
    if let Some(receipt) = submission.replay(tx)? {
        // A completed Gateway grade may be partial or incorrect. Never replace it with a local grade.
        if receipt["status"] == "GRADED" {
            let points = receipt["grading"]["score"].as_f64().ok_or(Error::Stale)?;
            check(
                receipt["score"].as_f64() == Some(points / 100.0)
                    && receipt["isCorrect"] == (points >= 80.0),
            )?;
        }
        return Ok(receipt);
    }
    submission.insert(tx, None)?;
    if kind != "SHORT_ANSWER" {
        return Ok(submission.receipt("SUBMITTED"));
    }
    let lower = submission.progress.language == Language::En;
    let reference = normalized(text(&answer["referenceAnswer"])?, lower);
    if reference.is_empty() {
        return failed(tx, submission, "E_REFERENCE_MISSING");
    }
    if normalized(submission.answer, lower) != reference {
        return Ok(submission.receipt("SUBMITTED"));
    }

    // A failure in grade, skill or daily progress must not discard the learner's answer.
    tx.execute_batch("SAVEPOINT grade_short_answer")?;
    let result = match settle(tx, submission) {
        Ok(receipt) => receipt,
        Err(_) => {
            tx.execute_batch("ROLLBACK TO grade_short_answer")?;
            failed(tx, submission, "E_SETTLE_BANK_GRADE")?
        }
    };
    tx.execute_batch("RELEASE grade_short_answer")?;
    Ok(result)
}

fn failed(tx: &Transaction<'_>, submission: &Submission<'_>, code: &str) -> Result<Value, Error> {
    changed(tx.execute(
        "UPDATE bank_submissions SET status='GRADING_FAILED',grading_error=?
         WHERE user_id=? AND submission_id=? AND status='SUBMITTED'",
        params![
            code,
            submission.progress.user,
            submission.input.submission_id
        ],
    )?)?;
    let mut receipt = submission.receipt("GRADING_FAILED");
    receipt["gradingError"] = json!(code);
    Ok(receipt)
}

fn settle(tx: &Transaction<'_>, submission: &Submission<'_>) -> Result<Value, Error> {
    let item = submission.item;
    let feedback = text(&item["explanation"])?.trim();
    check(!feedback.is_empty())?;
    let grade = json!({"score":100,"maxScore":100,"feedback":feedback,"suggestions":[]});
    changed(tx.execute(
        "UPDATE bank_submissions SET status='GRADED',is_correct=1,score=1,
         grading_json=?,model='exact-match',adapter='rule'
         WHERE user_id=? AND submission_id=? AND status='SUBMITTED'",
        params![
            grade.to_string(),
            submission.progress.user,
            submission.input.submission_id
        ],
    )?)?;
    let question = json!({"id":item["id"],"testedSkillId":item["skillIds"][0]});
    submission
        .progress
        .record(tx, &question, submission.attempt(true))?;
    let mut receipt = submission.receipt("GRADED");
    receipt["isCorrect"] = json!(true);
    receipt["score"] = json!(1);
    receipt["grading"] = grade;
    Ok(receipt)
}
