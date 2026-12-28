//! Recompute grades from stored questions before committing the exam and level.
use super::{
    Blueprint, Catalog, Error, Language, PrepareError, alphabet, changed, current, ensure_profiles,
    field, problem, timestamp,
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

impl Blueprint {
    fn verdict(
        &self,
        items: &[Value],
        attempts: &[Value],
        alphabet_ok: bool,
    ) -> Result<Value, Error> {
        let mut grades = HashMap::new();
        for a in attempts {
            let correct = a["gradingResult"]["isCorrect"]
                .as_bool()
                .ok_or(Error::Invalid)?;
            grades.insert(field(a, "itemId")?, correct);
        }
        let accuracy = grades.values().filter(|v| **v).count() as f64 / self.total_items as f64;
        let mut reasons = Vec::new();
        let mut groups = Vec::new();
        let mut uncovered = Vec::new();
        if accuracy < self.overall_pass {
            reasons.push(format!(
                "总正确率 {}% 未达 {}% 线",
                (accuracy * 100.).round(),
                (self.overall_pass * 100.).round()
            ));
        }
        let mut seen = HashSet::new();
        let mut questions = Vec::new();
        for item in items {
            let q = &item["question"];
            let key = (field(q, "content")?, field(q, "correctAnswer")?);
            seen.insert(key);
            let hit = *grades.get(field(item, "itemId")?).ok_or(Error::Invalid)?;
            questions.push((field(q, "testedSkillId")?, key, hit));
        }
        for group in &self.groups {
            let mut unique = HashSet::new();
            let (mut graded, mut correct) = (0, 0);
            for (skill, key, hit) in &questions {
                if group.skill_ids.iter().any(|s| s == skill) {
                    unique.insert(key);
                    graded += 1;
                    correct += usize::from(*hit);
                }
            }
            let label = &group.label;
            let distinct = unique.len();
            let thin = distinct < group.items;
            let met = !thin && graded > 0 && correct >= group.min_correct;
            if distinct == 0 {
                uncovered.push(&group.key);
                reasons.push(format!("{label}无有效题目，证据不足，暂不可晋级"));
            } else if thin {
                reasons.push(format!(
                    "{label}题量不足（{distinct}/{}），证据不足，暂不可晋级",
                    group.items
                ));
            } else if !met {
                reasons.push(format!(
                    "{label}未达标（{correct}/{graded}，线 {}）",
                    group.min_correct
                ));
            }
            groups.push(json!({"key":group.key,"label":label,"items":group.items,"distinct":distinct,
                "graded":graded,"correct":correct,"minCorrect":group.min_correct,"thin":thin,"met":met}));
        }
        if !alphabet_ok {
            reasons.push("字母基础未达标（量或正确率不够）".into());
        }
        Ok(
            json!({"passed":reasons.is_empty(),"accuracy":if accuracy.fract()==0. {json!(accuracy as u8)}else{json!(accuracy)},"graded":grades.len(),"blueprintVersion":self.version,
            "groups":groups,"uncoveredGroups":uncovered,"failReasons":reasons,"distinctItems":seen.len()}),
        )
    }
}

impl Catalog {
    pub fn finish_placement(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        exam_id: &str,
        run_id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_transaction(path, user, |db| {
            let exam = self
                .pending_exam(db, user, lang)?
                .filter(|e| e.receipt["id"] == exam_id && e.run["id"] == run_id)
                .ok_or_else(|| problem("定级考已交卷或与当前档案、试卷不符。"))?;
            let target = field(&exam.receipt, "targetLevel")?;
            let items = self.run_items(db, user, lang, run_id, None)?;
            let attempts = self.latest_attempts(db, run_id, None)?;
            let total = exam.blueprint.total_items;
            let graded = attempts.iter().filter(|a| a["status"] == "GRADED").count();
            if items.len() != total || graded != total {
                return Err(problem(format!(
                    "至少答完 {total} 道才交卷（当前 {graded} 道）"
                )));
            }
            let active = ensure_profiles(db, user, lang.code(), &now)?;
            let mut level = current(db, user, lang)?;
            self.complete_graded(db, &exam.run, lang, &items, &attempts, &now)?;
            let (n, hits) = alphabet(db, user, lang)?;
            let rules = &self.assembly["placement"];
            let alphabet_ok = lang == Language::En
                || (n
                    >= rules["examAlphabetQuestions"]
                        .as_i64()
                        .ok_or(Error::Invalid)?
                    && hits as f64 / n as f64
                        >= rules["examPass"].as_f64().ok_or(Error::Invalid)?);
            let mut result = exam.blueprint.verdict(&items, &attempts, alphabet_ok)?;
            let passed = result["passed"] == true;
            let status = if passed { "passed" } else { "failed" };
            let accuracy = result["accuracy"].as_f64().ok_or(Error::Invalid)?;
            let scores = result["groups"].to_string();
            changed(db.execute(
                "UPDATE placement_exams SET status=?,accuracy=?,completed_at=?,subscores_json=?
                WHERE id=? AND user_id=? AND language=? AND run_id=? AND status='pending'",
                params![
                    status,
                    accuracy,
                    now,
                    scores,
                    exam_id,
                    user,
                    lang.code(),
                    run_id
                ],
            )?)?;
            // A promotion from another session must never be undone.
            if passed && self.rank(&level)? < self.rank(target)? {
                changed(db.execute(
                    "UPDATE learner_language_profiles SET learner_level=?,updated_at=?
                     WHERE user_id=? AND language=?",
                    params![target, now, user, lang.code()],
                )?)?;
                if active {
                    changed(db.execute(
                        "UPDATE learner_profiles SET learner_level=?,updated_at=?
                         WHERE user_id=? AND target_language=?",
                        params![target, now, user, lang.code()],
                    )?)?;
                }
                level = target.to_owned();
            }
            result["level"] = json!(level);
            Ok(result)
        })
    }
}
