//! A placement is a frozen, self-contained quiz. A second start for the
//! same target resumes it; another target must never steal an open run.
mod paper;
mod verdict;

use super::{
    Catalog, Error, Language, PrepareError,
    assembly::{Source, field},
    timestamp,
};
use crate::desktop::{activity::ensure_profiles, changed};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blueprint {
    version: String,
    total_items: usize,
    overall_pass: f64,
    groups: Vec<Group>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    key: String,
    label: String,
    skill_ids: Vec<String>,
    items: usize,
    min_correct: usize,
}
struct Exam {
    receipt: Value,
    run: Value,
    blueprint: Blueprint,
}
fn problem(message: impl Into<String>) -> PrepareError {
    PrepareError::Placement(message.into())
}
fn alphabet(db: &Connection, user: &str, lang: Language) -> Result<(i64, i64), Error> {
    let prefix = match lang {
        Language::En => return Ok((0, 0)),
        Language::Ja => "jp.kana.*",
        Language::Ko => "ko.hangul.*",
    };
    let (n, hits, invalid): (i64, i64, i64) = db.query_row(
        "SELECT coalesce(sum(total_attempts),0),coalesce(sum(correct_attempts),0),
          count(*) FILTER(WHERE correct_attempts<0 OR total_attempts<correct_attempts)
         FROM skill_metrics WHERE user_id=? AND language=? AND skill_id GLOB ?",
        params![user, lang.code(), prefix],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if invalid != 0 {
        return Err(Error::Invalid);
    }
    Ok((n, hits))
}
fn current(db: &Connection, user: &str, lang: Language) -> Result<String, Error> {
    Ok(db.query_row(
        "SELECT learner_level FROM learner_language_profiles WHERE user_id=? AND language=?",
        params![user, lang.code()],
        |r| r.get(0),
    )?)
}
impl Catalog {
    fn rank(&self, level: &str) -> Result<usize, Error> {
        self.assembly["placement"]["levels"]
            .as_array()
            .and_then(|v| v.iter().position(|l| l == level))
            .ok_or(Error::Invalid)
    }
    fn pending_exam(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
    ) -> Result<Option<Exam>, Error> {
        let mut stmt = db.prepare(
            "SELECT id,run_id,target_level,created_at,blueprint_version,blueprint_json
             FROM placement_exams WHERE user_id=? AND language=? AND status='pending'",
        )?;
        let mut rows = stmt.query(params![user, lang.code()])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let id: String = row.get(0)?;
        let run_id: String = row.get(1)?;
        let target: String = row.get(2)?;
        let created: String = row.get(3)?;
        let version: String = row.get(4)?;
        let raw = super::decode(row.get(5)?)?;
        let bp: Blueprint = serde_json::from_value(raw.clone()).map_err(|_| Error::Invalid)?;
        // The renderer may not supply a blueprint or a pass line. Reject corrupt
        // snapshots rather than silently applying easier rules to existing papers.
        if rows.next()?.is_some()
            || bp.version != version
            || raw != self.assembly["placement"]["blueprints"][lang.code()][&target]
            || db.query_row(
                "SELECT count(*) FROM placement_exams WHERE run_id=?",
                [&run_id],
                |r| r.get::<_, i64>(0),
            )? != 1
        {
            return Err(Error::Invalid);
        }
        let run = self.frozen_run(db, user, lang, &run_id)?;
        self.validate_blocks(&run)?;
        let b = &run["blocks"][0];
        if run["status"] != "IN_PROGRESS"
            || run.get("completedAt").is_some()
            || run["blocks"].as_array().map(Vec::len) != Some(1)
            || b["kind"] != "QUIZ"
            || b["gradingMode"] != "AUTO_IMMEDIATE"
            || b["count"] != bp.total_items
        {
            return Err(Error::Invalid);
        }
        Ok(Some(Exam {
            run,
            blueprint: bp,
            receipt: json!({"id":id,"userId":user,"language":lang,"targetLevel":target,
            "runId":run_id,"status":"pending","createdAt":created,"blueprint":raw}),
        }))
    }
    pub(super) fn open_exam_run(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        id: &str,
    ) -> Result<Value, Error> {
        self.pending_exam(db, user, lang)?
            .filter(|exam| exam.run["id"] == id)
            .map(|exam| exam.run)
            .ok_or(Error::Stale)
    }

    pub fn start_placement(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        target: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_transaction(path, user, |db| {
            let code = lang.code();
            ensure_profiles(db, user, code, &now)?;
            let exam = match self.pending_exam(db, user, lang)? {
                Some(exam) if exam.receipt["targetLevel"] == target => exam,
                Some(_) => return Err(problem("当前语种已有未交卷的定级考，请选择原目标档继续。")),
                None => self.create_exam(db, user, lang, target, &now)?,
            };
            let id = field(&exam.run, "id")?;
            let items = self.run_items(db, user, lang, id, None)?;
            if items.is_empty() {
                // A Gateway run can exist before its first assembly. Never replace
                // a previously answered paper whose items are now missing.
                if db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM practice_item_attempts WHERE run_id=?)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )? {
                    return Err(Error::Invalid.into());
                }
                let source = Source {
                    db,
                    catalog: self,
                    user,
                    lang,
                    now: &now,
                    gate: self.question_gate(db, user, lang)?,
                    locked: HashSet::new(),
                };
                let questions = source.exam_questions(&exam.blueprint, target)?;
                source.persist(id, &exam.run["blocks"][0], &questions, 0)?;
            } else if items.len() != exam.blueprint.total_items
                || items.iter().any(|item| {
                    item["blockId"] != exam.run["blocks"][0]["id"]
                        || item["gradingMode"] != "AUTO_IMMEDIATE"
                })
            {
                return Err(problem("定级考试卷不完整，请核对已保存的考试记录。"));
            }
            Ok(json!({"runId": id, "exam": exam.receipt}))
        })
    }

    fn create_exam(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        target: &str,
        now: &str,
    ) -> Result<Exam, PrepareError> {
        let rules = &self.assembly["placement"];
        let level = current(db, user, lang)?;
        if self.rank(target)? <= self.rank(&level)? {
            return Err(problem(format!("目标档须高于当前档（当前{level}）")));
        }
        let threshold = rules["examAlphabetQuestions"]
            .as_i64()
            .ok_or(Error::Invalid)?;
        let (n, _) = alphabet(db, user, lang)?;
        if lang != Language::En && n < threshold {
            return Err(problem(format!(
                "先去字母工作室做满 {threshold} 道（当前 {n} 道），再来考"
            )));
        }
        let blueprint = &rules["blueprints"][lang.code()][target];
        let run_id = format!("prun_{:032x}", fastrand::u128(..));
        let block = json!({
            "id":format!("blk_{:032x}",fastrand::u128(..)), "kind":"QUIZ",
            "count":rules["examVocabQuestions"], "gradingMode":"AUTO_IMMEDIATE"
        });
        let run = json!({
            "id":run_id, "userId":user, "language":lang, "blocks":[block],
            "status":"IN_PROGRESS", "startedAt":now, "createdAt":now
        });
        self.insert_run(db, user, lang, run, None)?;
        let exam_id = format!("pexam_{:032x}", fastrand::u128(..));
        changed(db.execute(
            "INSERT INTO placement_exams(id,user_id,language,target_level,run_id,status,
             created_at,blueprint_version,blueprint_json) VALUES(?,?,?,?,?,'pending',?,?,?)",
            params![
                exam_id,
                user,
                lang.code(),
                target,
                run_id,
                now,
                field(blueprint, "version")?,
                blueprint.to_string()
            ],
        )?)?;
        Ok(self.pending_exam(db, user, lang)?.ok_or(Error::Invalid)?)
    }
}
