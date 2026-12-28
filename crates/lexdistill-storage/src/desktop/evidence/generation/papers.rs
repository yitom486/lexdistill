use super::*;

impl History<'_> {
    // Recheck both owners even when the caller previously listed the paper.
    pub(super) fn owned_paper(&self, task: &str, paper: &str) -> Result<(String, Value), Error> {
        check(valid_id(task) && valid_id(paper))?;
        let (title, raw) = self
            .db
            .query_row(
                "SELECT p.title,t.config_json FROM bank_papers p
             JOIN generation_tasks t ON t.id=p.task_id AND t.user_id=p.user_id
             WHERE p.id=? AND t.id=? AND t.user_id=?",
                params![paper, task, self.user],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        Ok((title, self.config(raw)?))
    }

    fn checked_snapshot(&self, row: &Row<'_>, config: &Value) -> Result<Value, Error> {
        let id: String = row.get(1)?;
        let snapshot = self.rules.parse("bankItem", row.get(2)?)?;
        let material = &snapshot["material"];
        check(
            snapshot["id"] == id
                && snapshot["language"] == self.lang.code()
                && snapshot["targetLevel"] == config["targetLevel"]
                && snapshot["answer"]["type"] == row.get::<_, String>(3)?
                && snapshot["materialId"] == json!(row.get::<_, Option<String>>(4)?)
                && material.is_null() == snapshot["materialId"].is_null()
                && (snapshot["category"] == "LISTENING") == (material["type"] == "LISTENING")
                && (!matches!(text(&snapshot["category"])?, "READING" | "CLOZE")
                    || material["type"] == "READING"),
        )?;
        Ok(snapshot)
    }

    pub(super) fn answer_item(
        &self,
        task: &str,
        paper: &str,
        question: &str,
    ) -> Result<Value, Error> {
        let (_, config) = self.owned_paper(task, paper)?;
        let mut stmt = self.db.prepare(
            "SELECT i.ordinal,i.question_id,i.snapshot_json,q.answer_type,q.material_id
             FROM bank_paper_items i JOIN bank_questions q ON q.id=i.question_id
             JOIN generation_tasks t ON t.id=? AND t.user_id=q.user_id
             WHERE i.paper_id=? AND i.question_id=? AND q.user_id=? AND q.language=?
             AND q.status='VALIDATED' AND t.status='COMPLETED'",
        )?;
        let mut rows = stmt.query(params![task, paper, question, self.user, self.lang.code()])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        check(u64::from(row.get::<_, u32>(0)?) < number(&config["maxPaperItems"])?)?;
        let item = self.checked_snapshot(row, &config)?;
        let category = text(&item["category"])?;
        let prefix = format!("{}.", self.lang.code());
        check(
            rows.next()?.is_none()
                && array(&config["allowedAnswerTypes"])?.contains(&item["answer"]["type"])
                && number(&config["categoryLimits"][category])? > 0
                && number(&item["difficultyTier"])? <= number(&config["maxDifficultyTier"])?
                && array(&item["skillIds"])?.iter().all(|id| {
                    id.as_str()
                        .is_some_and(|skill| valid_id(skill) && skill.starts_with(&prefix))
                }),
        )?;
        Ok(item)
    }

    pub(super) fn paper(&self, task: &str, paper: &str, view: PaperView) -> Result<Value, Error> {
        let (title, config) = self.owned_paper(task, paper)?;
        let review = matches!(view, PaperView::Review);
        // Reused questions share graded history across papers. Legacy submissions lack attempt_id.
        let mut stmt = self.db.prepare(
            "SELECT i.ordinal,i.question_id,i.snapshot_json,q.answer_type,q.material_id,
             CASE WHEN ?1 THEN EXISTS(
               SELECT 1 FROM bank_submissions s JOIN quiz_attempts a
                 ON a.user_id=s.user_id AND a.question_id=s.question_id AND a.language=q.language
                 AND (s.attempt_id=a.id OR (s.attempt_id IS NULL AND a.id GLOB 'att_[0-9]*:*'
                   AND substr(a.id,instr(a.id,':')+1)=s.user_id||':'||s.submission_id))
                 AND s.user_answer=a.user_answer AND s.is_correct=a.is_correct AND s.score=a.score
               WHERE s.user_id=q.user_id AND s.question_id=q.id AND s.status='GRADED'
             ) ELSE 0 END
             FROM bank_paper_items i LEFT JOIN bank_questions q
               ON q.id=i.question_id AND q.user_id=?2 AND q.language=?3
             WHERE i.paper_id=?4 ORDER BY i.ordinal",
        )?;
        let mut rows = stmt.query(params![review, self.user, self.lang.code(), paper])?;
        let mut items = vec![];
        while let Some(row) = rows.next()? {
            check(
                row.get::<_, u32>(0)? as usize == items.len()
                    && items.len() < number(&config["maxPaperItems"])? as usize,
            )?;
            let id: String = row.get(1)?;
            let snapshot = self.checked_snapshot(row, &config)?;
            let reviewed: bool = row.get(5)?;
            let question = if reviewed {
                snapshot
            } else {
                student(snapshot)?
            };
            items.push(if review {
                json!({"id":id,"reviewed":reviewed,"question":question})
            } else {
                question
            });
        }
        check(!items.is_empty())?;
        Ok(json!({"paperId":paper,"title":title,"items":items}))
    }

    pub(super) fn submissions(&self, task: &str, paper: &str) -> Result<Value, Error> {
        self.owned_paper(task, paper)?;
        let mut stmt=self.db.prepare(
            "SELECT s.submission_id,s.question_id,s.answer_type,s.user_answer,s.status,s.is_correct,s.score,
              s.time_spent_ms,s.attempt_id,s.grading_error,s.model,s.adapter,
              CASE WHEN s.status='GRADED' THEN s.grading_json END
             FROM bank_submissions s
             JOIN bank_paper_items i ON i.paper_id=s.paper_id AND i.question_id=s.question_id
             JOIN bank_questions q ON q.id=i.question_id AND q.user_id=s.user_id AND q.language=? AND q.answer_type=s.answer_type
             WHERE s.user_id=? AND s.task_id=? AND s.paper_id=? ORDER BY s.created_at,s.submission_id")?;
        let mut rows = stmt.query(params![self.lang.code(), self.user, task, paper])?;
        let mut submissions = vec![];
        while let Some(r) = rows.next()? {
            submissions.push(submission_row(r, task, paper)?);
        }
        let data = Value::Array(submissions);
        self.rules.validate("bankSubmissions", &data)?;
        Ok(data)
    }
}

pub(super) fn submission_row(r: &Row<'_>, task: &str, paper: &str) -> Result<Value, Error> {
    let grading: Option<Value> = r
        .get::<_, Option<String>>(12)?
        .map(|raw| serde_json::from_str(&raw))
        .transpose()
        .map_err(|_| Error::Invalid)?;
    Ok(json!({
        "taskId":task,"paperId":paper,"submissionId":r.get::<_,String>(0)?,
        "questionId":r.get::<_,String>(1)?,"answerType":r.get::<_,String>(2)?,
        "userAnswer":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,
        "isCorrect":r.get::<_,Option<bool>>(5)?,"score":r.get::<_,Option<f64>>(6)?,
        "timeSpentMs":r.get::<_,u32>(7)?,"attemptId":r.get::<_,Option<String>>(8)?,
        "gradingError":r.get::<_,Option<String>>(9)?,"model":r.get::<_,Option<String>>(10)?,
        "adapter":r.get::<_,Option<String>>(11)?,"grading":grading
    }))
}

// A positive list keeps future answer fields and listening transcripts out of attempts.
fn student(mut item: Value) -> Result<Value, Error> {
    let answer = &mut item["answer"];
    let fields: &[&str] = match text(&answer["type"])? {
        "MULTIPLE_CHOICE" => &["options"],
        "REORDER" => &["chunks"],
        "TRANSLATION" => &["targetLanguage"],
        "WRITING" => &["minWords", "maxWords"],
        "FILL_BLANK" | "SHORT_ANSWER" => &[],
        _ => return Err(Error::Invalid),
    };
    answer
        .as_object_mut()
        .ok_or(Error::Invalid)?
        .retain(|k, _| k == "type" || fields.contains(&k.as_str()));
    let material = &item["material"];
    if material["type"] == "LISTENING" {
        item["material"] = json!({"type":"LISTENING","mode":material["mode"],"title":material["title"],"withTranscript":false});
    }
    item.as_object_mut().ok_or(Error::Invalid)?.retain(|k, _| {
        matches!(
            k.as_str(),
            "id" | "language"
                | "category"
                | "targetLevel"
                | "difficultyTier"
                | "prompt"
                | "skillIds"
                | "materialId"
                | "material"
                | "answer"
        )
    });
    Ok(item)
}
