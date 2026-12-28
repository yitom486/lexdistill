//! Only the private model adapter can settle a saved answer. Freeze the exact task, item
//! and answer before sending, then compare again inside the statistics transaction.
use super::*;
use crate::desktop::skills;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BankGrade {
    task_id: String,
    paper_id: String,
    submission_id: String,
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "step", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Read,
    Settle {
        revision: String,
        model: String,
        adapter: String,
        grade: Option<Value>,
        error: Option<String>,
    },
}

impl BankGrade {
    pub(in crate::desktop::evidence) fn apply(
        &self,
        rules: &Resources,
        tx: &Transaction<'_>,
        user: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        let task = &self.task_id;
        let paper = &self.paper_id;
        let key = &self.submission_id;
        check(valid_id(task) && valid_id(paper) && valid_id(key))?;
        let (mut row, language) = {
            let mut stmt=tx.prepare("SELECT s.submission_id,s.question_id,s.answer_type,s.user_answer,s.status,s.is_correct,s.score,
            s.time_spent_ms,s.attempt_id,s.grading_error,s.model,s.adapter,s.grading_json,q.language
            FROM bank_submissions s JOIN bank_questions q ON s.user_id=q.user_id AND s.question_id=q.id
            WHERE s.user_id=? AND s.task_id=? AND s.paper_id=? AND s.submission_id=?")?;
            let mut rows = stmt.query(params![user, task, paper, key])?;
            let r = rows.next()?.ok_or(Error::NotFound)?;
            (
                papers::submission_row(r, task, paper)?,
                Language::parse(&r.get::<_, String>(13)?)?,
            )
        };
        rules.validate("bankSubmissions", &json!([row]))?;
        let history = History {
            db: tx,
            rules,
            user,
            lang: language,
            now: ms,
        };
        let question_id = text(&row["questionId"])?;
        let item = history.answer_item(task, paper, question_id)?;
        let (title, config) = history.owned_paper(task, paper)?;
        check(matches!(
            text(&item["answer"]["type"])?,
            "WRITING" | "TRANSLATION" | "SHORT_ANSWER"
        ))?;
        let input = GenerationAnswer {
            task_id: task.clone(),
            paper_id: paper.clone(),
            submission_id: key.clone(),
            question_id: question_id.into(),
            user_answer: text(&row["userAnswer"])?.into(),
            time_spent_ms: u32::try_from(number(&row["timeSpentMs"])?)
                .map_err(|_| Error::Invalid)?,
        };
        let day = DateTime::from_timestamp_millis(ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        let now = timestamp(ms)?;
        let progress = Progress {
            user,
            language,
            day,
            now: &now,
        };
        let id = attempt_id(user, key);
        let sub = Submission {
            input: &input,
            progress,
            item: &item,
            answer: &input.user_answer,
            id: &id,
        };
        let replay = sub.replay(tx)?.ok_or(Error::NotFound)?;
        row["attemptId"] = json!(id);
        if replay["status"] == "GRADED" {
            let points = replay["grading"]["score"].as_f64().ok_or(Error::Invalid)?;
            check(
                replay["score"].as_f64() == Some(points / 100.0)
                    && replay["isCorrect"] == (points >= 80.0),
            )?;
        }
        let current = hash((user, &row, &item, &title, &config["modelId"]))?;
        let wrap = |data: Value| json!({"kind":"bank","taskId":task,"paperId":paper,"submissionId":key,"value":data});
        let Action::Settle {
            revision,
            model,
            adapter,
            grade,
            error,
        } = &self.action
        else {
            return Ok(wrap(
                json!({"submission":row,"item":item,"modelId":config["modelId"],"paper":{"paperId":paper,"title":title},"revision":current}),
            ));
        };
        if replay["status"] == "GRADED" {
            return Ok(wrap(replay));
        }
        if *revision != current {
            return Err(Error::Stale);
        }
        check(!model.trim().is_empty() && !adapter.trim().is_empty())?;
        if let Some(g) = grade {
            row["grading"] = g.clone();
            rules.validate("bankSubmissions", &json!([row]))?;
        }
        if let Some(code) = error {
            check(!code.trim().is_empty())?;
            return Ok(wrap(sub.grade_failed(
                tx,
                code,
                model,
                adapter,
                grade.as_ref(),
            )?));
        }
        let g = grade.as_ref().ok_or(Error::Invalid)?;
        let reference = &item["answer"][if item["answer"]["type"] == "WRITING" {
            "sampleAnswer"
        } else {
            "referenceAnswer"
        }];
        check(!text(reference)?.trim().is_empty())?;
        let score = g["score"].as_f64().ok_or(Error::Invalid)?;
        let correct = score >= 80.0;
        let mut receipt = sub.receipt("GRADED");
        receipt["grading"] = g.clone();
        receipt["score"] = json!(score / 100.0);
        receipt["isCorrect"] = json!(correct);
        rules.validate("bankSubjectiveResult", &receipt)?;
        // A statistics failure must not discard an accepted model receipt.
        tx.execute_batch("SAVEPOINT grade_bank")?;
        if sub
            .record_grade(tx, &receipt, model, adapter, reference)
            .is_err()
        {
            tx.execute_batch("ROLLBACK TO grade_bank")?;
            receipt = sub.grade_failed(tx, "E_SETTLE_BANK_GRADE", model, adapter, Some(g))?;
        }
        tx.execute_batch("RELEASE grade_bank")?;
        Ok(wrap(receipt))
    }
}

impl Submission<'_> {
    fn grade_failed(
        &self,
        tx: &Transaction<'_>,
        code: &str,
        model: &str,
        adapter: &str,
        grade: Option<&Value>,
    ) -> Result<Value, Error> {
        changed(tx.execute("UPDATE bank_submissions SET status='GRADING_FAILED',grading_error=?,model=?,adapter=?,grading_json=?,updated_at=?
        WHERE user_id=? AND submission_id=? AND status IN ('SUBMITTED','GRADING_FAILED')",
        params![code,model,adapter,grade.map(Value::to_string),self.progress.now,self.progress.user,self.input.submission_id])?)?;
        let mut receipt = self.receipt("GRADING_FAILED");
        receipt["gradingError"] = json!(code);
        Ok(receipt)
    }

    fn record_grade(
        &self,
        tx: &Transaction<'_>,
        receipt: &Value,
        model: &str,
        adapter: &str,
        reference: &Value,
    ) -> Result<(), Error> {
        let g = &receipt["grading"];
        let skill = text(&self.item["skillIds"][0])?;
        let question = &self.input.question_id;
        let correct = receipt["isCorrect"] == true;
        let score = receipt["score"].as_f64().ok_or(Error::Invalid)?;
        let p = &self.progress;
        changed(tx.execute("UPDATE bank_submissions SET status='GRADED',grading_error=NULL,model=?,adapter=?,grading_json=?,is_correct=?,score=?,updated_at=?
        WHERE user_id=? AND submission_id=? AND status IN ('SUBMITTED','GRADING_FAILED')",
        params![model,adapter,g.to_string(),correct,score,p.now,p.user,self.input.submission_id])?)?;
        p.record_attempt(
            tx,
            question,
            skill,
            &Attempt {
                score,
                ..self.attempt(correct)
            },
        )?;
        skills::record_practice(tx, p.user, p.language, skill, correct, p.now)?;
        if !correct {
            let q = json!({"id":question,"type":"TRANSLATION","prompt":"自适应客观题","content":self.item["prompt"],
             "correctAnswer":reference,"explanation":g["feedback"],"testedSkillId":skill,"difficultyTier":3});
            let mut grading = json!({"questionId":question,"isCorrect":false,"score":g["score"],"correctAnswer":reference,
            "userSubmission":self.answer,"explanation":g["feedback"],"mistakeRecorded":true});
            if !g["revisedAnswer"].is_null() {
                grading["refinementSuggestion"] = g["revisedAnswer"].clone();
            }
            p.record_mistake(tx, &q, self.answer, &grading)?;
        }
        Ok(())
    }
}
