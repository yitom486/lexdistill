//! Probe above the ordinary lesson and level gates. Rotate the grouped stock
//! on a retake before filling flex slots from unused questions.
use super::super::sources::pool_question;
use super::{Blueprint, Error, PrepareError, Source, field, problem};
use crate::desktop::objective::grade;
use rusqlite::params;
use serde_json::{Value, json};
use std::collections::HashSet;

impl Source<'_> {
    fn exam_pool(&self, skills: &[String], limit: usize) -> Result<Vec<Value>, Error> {
        let mut stmt = self.db.prepare(
            "SELECT *,CASE type WHEN 'CHOICE' THEN 'MULTIPLE_CHOICE'
          WHEN 'FILL_BLANK' THEN 'FILL_IN_BLANK' WHEN 'REORDER' THEN 'SENTENCE_REORDER'
          ELSE type END AS format FROM quiz_questions
          WHERE user_id IN (?1,'default_user') AND language=?2 AND
           (json_array_length(?3)=0 OR tested_skill_id IN (SELECT value FROM json_each(?3)))
          ORDER BY created_at DESC,id LIMIT ?4",
        )?;
        let mut rows = stmt.query(params![
            self.user,
            self.lang.code(),
            json!(skills).to_string(),
            limit as i64
        ])?;
        let mut pool = Vec::new();
        while let Some(row) = rows.next()? {
            if matches!(
                row.get::<_, String>("format")?.as_str(),
                "MULTIPLE_CHOICE" | "FILL_IN_BLANK" | "SENTENCE_REORDER"
            ) {
                pool.push(pool_question(row)?);
            }
        }
        Ok(pool)
    }

    pub(super) fn exam_questions(
        &self,
        bp: &Blueprint,
        target: &str,
    ) -> Result<Vec<Value>, PrepareError> {
        let rotation: i64 = self.db.query_row(
            "SELECT count(*) FROM placement_exams
             WHERE user_id=? AND target_level=? AND status IN ('passed','failed')",
            params![self.user, target],
            |r| r.get(0),
        )?;
        let mut templates = vec![];
        for row in self.content_templates("generate_quiz")? {
            let mut q = row["payload"]["question"].clone();
            if !q.is_object() {
                return Err(Error::Invalid.into());
            }
            q["id"] = json!(format!("q_bp_{:032x}", fastrand::u128(..)));
            if q["difficultyTier"].is_null() {
                q["difficultyTier"] = row["difficulty"].clone();
            }
            templates.push(q);
        }
        let mut selected = vec![];
        let mut seen = HashSet::new();
        let mut ids = HashSet::new();
        let mut pick = |items: Vec<Value>, limit: usize| -> Result<usize, Error> {
            let stop = (selected.len() + limit).min(bp.total_items);
            for q in items {
                if selected.len() == stop {
                    break;
                }
                let id = field(&q, "id")?;
                let answer = field(&q, "correctAnswer")?;
                let key = (field(&q, "content")?.to_owned(), answer.to_owned());
                if seen.contains(&key) || ids.contains(id) {
                    continue;
                }
                if !matches!(
                    field(&q, "type")?,
                    "MULTIPLE_CHOICE" | "FILL_IN_BLANK" | "SENTENCE_REORDER"
                ) || !grade(&q, self.lang, answer)?
                {
                    return Err(Error::Invalid);
                }
                seen.insert(key);
                ids.insert(id.to_owned());
                selected.push(q);
            }
            Ok(selected.len())
        };
        for g in &bp.groups {
            let mut pool = self.exam_pool(&g.skill_ids, g.items * 4 + 8)?;
            for skill in &g.skill_ids {
                pool.extend(
                    templates
                        .iter()
                        .filter(|q| q["testedSkillId"] == *skill)
                        .cloned(),
                );
            }
            let n = pool.len();
            if n > 0 {
                pool.rotate_left(rotation as usize % n);
            }
            pick(pool, g.items)?;
        }
        if pick(templates, bp.total_items)? < bp.total_items {
            pick(self.exam_pool(&[], bp.total_items * 4 + 8)?, bp.total_items)?;
        }
        if selected.len() != bp.total_items {
            return Err(problem(format!(
                "定级考需要 {} 道不同的题目，当前只有 {} 道，未创建新试卷。",
                bp.total_items,
                selected.len()
            )));
        }
        Ok(selected)
    }
}
