//! Frozen practice runs, local assembly and drafts. Reads never replay writes.
mod assembly;
mod assessment;
pub use assessment::AssessmentItem;
mod completion;
mod content;
pub use content::ContentRequest;
mod objective;
mod placement;
mod runs;
mod sources;
mod subjective;
mod templates;
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    timestamp,
};
pub use objective::ObjectiveAnswer;
pub use runs::{SaveDraft, StartRun};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};
pub use subjective::SubjectiveAnswers;
pub use templates::TemplateChange;

fn decode(raw: String) -> Result<Value, Error> {
    serde_json::from_str(&raw).map_err(|_| Error::Invalid)
}

fn omit_nulls(mut value: Value) -> Value {
    if let Some(fields) = value.as_object_mut() {
        fields.retain(|_, v| !v.is_null());
    }
    value
}

impl Catalog {
    pub fn practice_runs(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Value>, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut stmt = db.prepare(
            "SELECT id,status,started_at,template_id,template_revision FROM practice_plan_runs
            WHERE user_id=?1 AND language=?2
            AND NOT EXISTS (SELECT 1 FROM placement_exams p WHERE p.run_id=practice_plan_runs.id)
            ORDER BY created_at DESC,id",
        )?;
        let mut rows = stmt.query(params![user, lang.code()])?;
        let mut list = Vec::new();
        while let Some(r) = rows.next()? {
            let header = omit_nulls(
                json!({"id":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?,
                "startedAt":r.get::<_,String>(2)?,"templateId":r.get::<_,Option<String>>(3)?,
                "templateRevision":r.get::<_,Option<i64>>(4)?}),
            );
            self.evidence.validate("runHeader", &header)?;
            list.push(header);
        }
        Ok(list)
    }

    pub(super) fn active_practice_runs(
        &self,
        path: &Path,
        user: &str,
        language: Option<Language>,
    ) -> Result<Vec<Value>, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut stmt = db.prepare(
            "SELECT template_id,template_revision,blocks_json,status,started_at,completed_at,created_at,id,language
             FROM practice_plan_runs WHERE user_id=?1 AND (?2 IS NULL OR language=?2) AND status='IN_PROGRESS'
             AND NOT EXISTS (SELECT 1 FROM placement_exams p WHERE p.run_id=practice_plan_runs.id)
             ORDER BY created_at DESC,id",
        )?;
        let mut rows = stmt.query(params![user, language.map(Language::code)])?;
        let mut runs = Vec::new();
        while let Some(row) = rows.next()? {
            runs.push(self.decode_run(row, user)?);
        }
        Ok(runs)
    }

    fn frozen_run(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        id: &str,
    ) -> Result<Value, Error> {
        let mut stmt = db.prepare(
            "SELECT template_id,template_revision,blocks_json,status,started_at,completed_at,created_at,id,language
             FROM practice_plan_runs WHERE id=?1 AND user_id=?2 AND language=?3",
        )?;
        let mut rows = stmt.query(params![id, user, lang.code()])?;
        self.decode_run(rows.next()?.ok_or(Error::Stale)?, user)
    }

    fn decode_run(&self, r: &rusqlite::Row<'_>, user: &str) -> Result<Value, Error> {
        let run = omit_nulls(json!({
            "id": r.get::<_,String>(7)?, "userId": user, "language": r.get::<_,String>(8)?,
            "templateId": r.get::<_, Option<String>>(0)?,
            "templateRevision": r.get::<_, Option<i64>>(1)?,
            "blocks": decode(r.get(2)?)?,
            "status": r.get::<_, String>(3)?,
            "startedAt": r.get::<_, String>(4)?,
            "completedAt": r.get::<_, Option<String>>(5)?,
            "createdAt": r.get::<_, String>(6)?,
        }));
        self.evidence.validate("run", &run)?;
        Ok(run)
    }

    pub fn practice_run(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        id: &str,
    ) -> Result<Value, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let run = self.frozen_run(&tx, user, lang, id)?;
        let attempts = self.latest_attempts(&tx, id, None)?;
        // Only active ordinary runs can feed the local completion path. Preserve
        // historical summaries and leave explicit model receipts to the Gateway.
        if run["status"] == "IN_PROGRESS"
            && attempts.iter().any(|a| a["status"] == "GRADED")
            && !runs::is_placement(&tx, id)?
        {
            self.validate_blocks(&run)?;
            let items = self.run_items(&tx, user, lang, id, None)?;
            let mut by_id = std::collections::HashMap::new();
            for item in &items {
                by_id.insert(objective::text(item, "itemId")?, item);
            }
            for a in attempts.iter().filter(|a| a["status"] == "GRADED") {
                let item = by_id
                    .get(objective::text(a, "itemId")?)
                    .ok_or(Error::Invalid)?;
                let kind = objective::check_item(&tx, &run, item, lang)?;
                if kind == objective::Kind::Rule
                    && matches!(
                        a["gradingResult"]["source"].as_str(),
                        Some("ai" | "rule-fallback")
                    )
                {
                    continue;
                }
                self.verified_grade(item, a, lang, kind)?;
            }
        }
        Ok(json!({"run":run,"attempts":attempts}))
    }

    fn latest_attempts(
        &self,
        db: &Connection,
        id: &str,
        item: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        let mut stmt = db.prepare(
            "SELECT id,block_id,item_id,status,user_answer,grading_result_json,
                    time_spent_ms,submitted_at,graded_at
             FROM practice_item_attempts WHERE run_id=?1 AND (?2 IS NULL OR item_id=?2) ORDER BY attempt_no DESC",
        )?;
        let mut rows = stmt.query(params![id, item])?;
        let mut seen = HashSet::new();
        let mut attempts = Vec::new();
        while let Some(r) = rows.next()? {
            let item: String = r.get(2)?;
            if !seen.insert(item.clone()) {
                continue;
            }
            let grade = r.get::<_, Option<String>>(5)?.map(decode).transpose()?;
            let entry = omit_nulls(
                json!({"id":r.get::<_,String>(0)?,"runId":id,"blockId":r.get::<_,String>(1)?,
                "itemId":item,"status":r.get::<_,String>(3)?,"userAnswer":r.get::<_,Option<String>>(4)?,
                "gradingResult":grade,"timeSpentMs":r.get::<_,Option<i64>>(6)?,
                "submittedAt":r.get::<_,Option<String>>(7)?,"gradedAt":r.get::<_,Option<String>>(8)?}),
            );
            self.evidence.validate("attempt", &entry)?;
            attempts.push(entry);
        }
        Ok(attempts)
    }

    pub fn practice_run_items(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        id: &str,
    ) -> Result<Vec<Value>, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        self.frozen_run(&tx, user, lang, id)?;
        Ok(self.run_items(&tx, user, lang, id, None)?)
    }

    fn run_items(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        id: &str,
        item: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        // Preserve the collection index order used by the Gateway for equal sort orders.
        let mut stmt = db.prepare(
            "SELECT i.id,coalesce(c.block_id,''),coalesce(c.grading_mode,'AUTO_IMMEDIATE'),
            i.question_json,c.user_id=?2 AND i.user_id=?2 AND c.language=?3 AND i.language=?3
            FROM practice_collections c LEFT JOIN practice_items i ON i.collection_id=c.id
            WHERE c.plan_run_id=?1 AND (?4 IS NULL OR i.id=?4) ORDER BY i.sort_order,c.id,i.rowid",
        )?;
        let mut rows = stmt.query(params![id, user, lang.code(), item])?;
        let mut list = Vec::new();
        while let Some(r) = rows.next()? {
            if r.get::<_, Option<bool>>(4)? != Some(true) {
                return Err(Error::Invalid);
            }
            let row = json!({"itemId":r.get::<_,String>(0)?,"blockId":r.get::<_,String>(1)?,
                "gradingMode":r.get::<_,String>(2)?,"question":decode(r.get(3)?)?});
            self.evidence.validate("runItem", &row)?;
            list.push(row);
        }
        Ok(list)
    }

    pub fn practice_summary(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let data = self.practice_run(path, user, lang, id)?;
        Ok(summary(&data["run"], &data["attempts"], &timestamp(ms)?)?)
    }
}

// Keep the learning package's scoring denominator and stable first-seen issue ordering.
fn summary(run: &Value, attempts: &Value, generated: &str) -> Result<Value, Error> {
    let mut total = 0;
    for block in run["blocks"].as_array().ok_or(Error::Invalid)? {
        total += block["count"].as_u64().ok_or(Error::Invalid)?;
    }
    let (mut submitted, mut graded, mut correct) = (0u64, 0u64, 0u64);
    let mut sum = 0.;
    let mut counts = indexmap::IndexMap::<&str, usize>::new();
    for row in attempts.as_array().ok_or(Error::Invalid)? {
        match row["status"].as_str() {
            Some("GRADED") => {
                graded += 1;
                submitted += 1;
            }
            Some("SUBMITTED") => {
                submitted += 1;
                continue;
            }
            _ => continue,
        }
        let grade = &row["gradingResult"];
        correct += u64::from(grade["isCorrect"] == true);
        sum += grade["score"].as_f64().unwrap_or_default();
        if let Some(issues) = grade["issues"].as_array() {
            for issue in issues.iter().filter_map(Value::as_str) {
                *counts.entry(issue).or_default() += 1;
            }
        }
    }
    counts.sort_by(|_, a, _, b| b.cmp(a));
    let issues: Vec<_> = counts.into_keys().take(3).collect();
    // A completed run can have fewer eligible questions than its requested template.
    if run["status"] == "COMPLETED"
        && graded > 0
        && graded == attempts.as_array().ok_or(Error::Invalid)?.len() as u64
    {
        total = graded;
    }
    let rate = correct as f64 / graded.max(1) as f64;
    let accuracy = (rate * 100.).round() as u64;
    let average = (sum / graded.max(1) as f64 * 10.).round() / 10.;
    let mut suggestions = Vec::new();
    if submitted < total {
        suggestions.push(format!(
            "尚有 {} 题未提交，建议继续完成后复盘。",
            total - submitted
        ));
    }
    if graded > 0 && rate < 0.6 {
        suggestions.push("正确率偏低，建议针对错题再做一轮靶向练习。".into());
    }
    if !issues.is_empty() {
        suggestions.push(format!(
            "高频问题：{}；下次计划可加相关靶向块。",
            issues.join("、")
        ));
    }
    if suggestions.is_empty() {
        suggestions.push("本次完成质量良好，可按原计划继续推进。".into());
    }
    Ok(
        json!({"runId":run["id"],"userId":run["userId"],"language":run["language"],"source":"local",
        "summary":format!("共 {total} 题，已提交 {submitted}，已批改 {graded}，正确 {correct}（{accuracy}%）。"),
        "totalItems":total,"submittedCount":submitted,"gradedCount":graded,"correctCount":correct,
        "averageScore":if average.fract()==0. {json!(average as i64)}else{json!(average)},
        "commonIssues":issues,"nextPlanSuggestions":suggestions,"generatedAt":generated}),
    )
}
