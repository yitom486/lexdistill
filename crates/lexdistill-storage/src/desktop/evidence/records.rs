use super::grading::WritingMeta;
use super::*;

impl Resources {
    pub(super) fn reading(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        out: &mut Vec<Entry>,
    ) -> Result<(), Error> {
        let mut query=db.prepare(
            "SELECT a.set_id,a.round,a.receipt_json,a.review_json,d.user_id
             FROM reading_attempts a JOIN documents d ON d.id=a.set_id
             WHERE a.user_id=?1 AND lower(d.language)=?2 AND d.source_kind IN ('ai_generated','news','user_import')
             AND d.user_id IN (?1,'system','default_user')")?;
        let mut rows = query.query(params![user, lang.code()])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if row.get::<_, String>(4)? == "default_user" && !self.shared.contains(&id) {
                continue;
            }
            let round: u32 = row.get(1)?;
            let receipt = self.parse("reading", row.get(2)?)?;
            let answers = array(&receipt["answers"])?;
            let score = number(&receipt["score"])?;
            check(
                receipt["setId"] == id
                    && receipt["round"] == round
                    && score <= answers.len() as u64,
            )?;
            let mut entry = Entry::new(
                "reading",
                hash(("reading", user, lang, &id, round))?,
                text(&receipt["day"])?,
                format!("{}.reading.comprehension", prefix(lang)),
            )?;
            entry.round = Some(round);
            entry.total = answers.len() as u64;
            entry.correct = Some(score);
            entry.exposure(round > 1);
            out.push(entry);
            let Some(raw) = row.get::<_, Option<String>>(3)? else {
                continue;
            };
            let review = self.parse("review", raw)?;
            let index = number(&review["index"])? as usize;
            check(
                review["setId"] == id
                    && review["round"] == round
                    && review["day"] == receipt["day"]
                    && answers.get(index) == Some(&review["selected"]),
            )?;
            if let Some(result) = review.get("result") {
                let correct = review["question"]["correctAnswer"] == result["answer"];
                let date = text(&result["day"])?;
                check(date > text(&receipt["day"])? && result["correct"] == correct)?;
                let mut entry = Entry::new(
                    "review",
                    hash(("review", user, lang, id, round))?,
                    date,
                    format!("{}.reading.evidence", prefix(lang)),
                )?;
                entry.round = Some(round);
                entry.correct = Some(u64::from(correct));
                out.push(entry);
            }
        }
        Ok(())
    }

    pub(super) fn writing(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        out: &mut Vec<Entry>,
    ) -> Result<(), Error> {
        let mut query=db.prepare(
            "SELECT c.request_id,c.skill_id,c.graded_at,c.model_id,c.rubric_version,c.integrity_hash,r.fingerprint,r.grade_json
             FROM writing_grade_context c JOIN writing_receipts r ON c.user_id=r.user_id AND c.request_id=r.request_id
             WHERE c.user_id=?1 AND c.language=?2 AND r.completed=1")?;
        let mut rows = query.query(params![user, lang.code()])?;
        while let Some(row) = rows.next()? {
            let request: String = row.get(0)?;
            let skill: String = row.get(1)?;
            let at: String = row.get(2)?;
            let model: String = row.get(3)?;
            let rubric: String = row.get(4)?;
            let raw: String = row.get(7)?;
            let meta = WritingMeta {
                user_id: user,
                request_id: &request,
                language: lang.code(),
                skill_id: &skill,
                graded_at: &at,
                model_id: &model,
                rubric_version: &rubric,
            };
            check(row.get::<_, String>(5)? == meta.digest(&row.get::<_, String>(6)?, &raw)?)?;
            let grade = self.parse("grade", raw)?;
            let score = number(&grade["score"])?;
            check(
                grade["isCorrect"] == (score >= 80)
                    && grade["mistakeRecorded"].as_bool().unwrap_or(false) == (score < 80),
            )?;
            let mut entry = Entry::new(
                "writing",
                hash(("writing", user, lang, request))?,
                &at,
                skill,
            )?;
            entry.writing =
                Some(json!({"score":score,"modelId":model.trim(),"rubricVersion":rubric}));
            entry.grading = "model";
            out.push(entry);
        }
        Ok(())
    }
}

fn quiz_skill(lang: Language, skill: String) -> String {
    let scope = format!("{}.", prefix(lang));
    if skill.starts_with(&scope) {
        skill
    } else {
        format!("{scope}unmapped")
    }
}

pub(super) fn quizzes(
    db: &Connection,
    user: &str,
    lang: Language,
    out: &mut Vec<Entry>,
) -> Result<(), Error> {
    let mut query=db.prepare(
        "SELECT a.id,a.question_id,a.tested_skill_id,a.created_at,a.is_correct,b.answer_type,b.question_id,
          b.submission_id,b.is_correct,b.status,b.model,
          CASE WHEN b.submission_id IS NOT NULL THEN coalesce(m.type,b.answer_type)
               WHEN json_valid(q.extras_json) THEN CASE
                   WHEN json_type(q.extras_json,'$.reading')='object' THEN 'READING'
                   WHEN json_type(q.extras_json,'$.dictation')='object' THEN 'DICTATION'
                   ELSE q.type END
               ELSE q.type END
         FROM quiz_attempts a LEFT JOIN bank_submissions b ON b.attempt_id=a.id AND b.user_id=a.user_id
         LEFT JOIN quiz_questions q ON q.id=a.question_id AND q.user_id=a.user_id AND q.language=a.language
         LEFT JOIN bank_questions k ON k.id=b.question_id AND k.user_id=a.user_id AND k.language=a.language
         LEFT JOIN bank_materials m ON m.id=k.material_id AND m.user_id=a.user_id AND m.language=a.language
         WHERE a.user_id=?1 AND a.language=?2 ORDER BY a.created_at,a.rowid")?;
    let mut rows = query.query(params![user, lang.code()])?;
    let mut encountered = HashSet::new();
    while let Some(row) = rows.next()? {
        let q: String = row.get(1)?;
        let correct = u64::from(row.get::<_, u32>(4)?);
        check(correct <= 1)?;
        let submission: Option<String> = row.get(7)?;
        let (source, id) = if let Some(id) = submission {
            check(
                row.get::<_, String>(9)? == "GRADED"
                    && row.get::<_, String>(6)? == q
                    && correct == u64::from(row.get::<_, u32>(8)?),
            )?;
            ("generated", hash(("submission", user, lang, id))?)
        } else {
            (
                "quiz",
                hash(("quiz", user, lang, row.get::<_, String>(0)?))?,
            )
        };
        let mut entry = Entry::new(
            source,
            id,
            &row.get::<_, String>(3)?,
            quiz_skill(lang, row.get(2)?),
        )?;
        entry.topic = row
            .get::<_, Option<String>>(11)?
            .as_deref()
            .and_then(topics::topic);
        entry.exposure(!encountered.insert((source, q)));
        entry.correct = Some(correct);
        entry.grading = match row.get::<_, Option<String>>(5)?.as_deref() {
            Some("MULTIPLE_CHOICE" | "FILL_BLANK" | "REORDER") => "key",
            _ if row
                .get::<_, Option<String>>(10)?
                .is_some_and(|s| !s.is_empty()) =>
            {
                "model"
            }
            _ => "unknown",
        };
        out.push(entry);
    }
    Ok(())
}

// Pending submissions appear in history, but are not attempts in a tutor topic.
pub(super) fn pending(
    db: &Connection,
    user: &str,
    lang: Language,
    out: &mut Vec<Entry>,
) -> Result<(), Error> {
    let mut query = db.prepare(
        "SELECT b.submission_id,b.status,b.created_at,json_extract(q.skill_ids_json,'$[0]')
         FROM bank_submissions b JOIN bank_questions q ON q.id=b.question_id AND q.user_id=b.user_id
         JOIN bank_papers p ON p.id=b.paper_id AND p.task_id=b.task_id AND p.user_id=b.user_id
         JOIN bank_paper_items i ON i.paper_id=p.id AND i.question_id=q.id
         WHERE b.user_id=?1 AND q.language=?2 AND b.status IN ('SUBMITTED','GRADING_FAILED')",
    )?;
    let mut rows = query.query(params![user, lang.code()])?;
    while let Some(row) = rows.next()? {
        let id = hash(("submission", user, lang, row.get::<_, String>(0)?))?;
        let mut entry = Entry::new(
            "generated",
            id,
            &row.get::<_, String>(2)?,
            quiz_skill(lang, row.get(3)?),
        )?;
        entry.grading = if row.get::<_, String>(1)? == "SUBMITTED" {
            "ungraded"
        } else {
            "grading-failed"
        };
        out.push(entry);
    }
    Ok(())
}
