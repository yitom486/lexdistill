use super::*;
use rusqlite::OptionalExtension;

#[derive(Clone, Copy, Serialize, Deserialize)]
pub enum Goal {
    #[serde(rename = "IELTS")]
    Ielts,
    #[serde(rename = "JLPT_N2")]
    JlptN2,
}
impl Goal {
    fn code(self) -> &'static str {
        match self {
            Self::Ielts => "IELTS",
            Self::JlptN2 => "JLPT_N2",
        }
    }
    pub fn language(self) -> Language {
        match self {
            Self::Ielts => Language::En,
            Self::JlptN2 => Language::Ja,
        }
    }
}
impl Resources {
    fn receipt(&self, goal: Goal, id: &str, round: u32, raw: String) -> Result<Value, Error> {
        let value = self.parse("exam", raw)?;
        let item = &value["item"];
        let response = &value["response"];
        let result = &value["result"];
        check(item["id"] == id && item["goal"] == goal.code() && value["round"] == round)?;
        if item["kind"] == "objective" {
            let count = array(&item["options"])?.len() as u64;
            let selected = number(&response["index"])?;
            let answer = number(&result["answerIndex"])?;
            check(selected < count && answer < count && result["correct"] == (selected == answer))?;
        } else {
            let index = number(&response["criterion"])? as usize;
            check(result["type"] == "self" && result["basis"] == item["criteria"][index])?;
        }
        Ok(value)
    }
    pub(super) fn exam_entries(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        out: &mut Vec<Entry>,
    ) -> Result<(), Error> {
        let goal = match lang {
            Language::En => Goal::Ielts,
            Language::Ja => Goal::JlptN2,
            Language::Ko => return Ok(()),
        };
        let mut stmt = db.prepare(
            "SELECT item_id,round,receipt_json FROM exam_attempts WHERE user_id=?1 AND goal=?2",
        )?;
        let mut rows = stmt.query(params![user, goal.code()])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let round = row.get(1)?;
            let v = self.receipt(goal, &id, round, row.get(2)?)?;
            let skill = if id == "ielts-reading-park-v1" {
                "en.reading.contradiction_vs_missing".into()
            } else {
                format!("{}.{}.{}", prefix(lang), text(&v["item"]["skill"])?, id)
            };
            let mut entry = Entry::new(
                "exam",
                hash(("exam", user, goal, id, round))?,
                text(&v["answeredAt"])?,
                skill,
            )?;
            entry.topic = topics::topic(&text(&v["item"]["skill"])?.to_ascii_uppercase());
            entry.round = Some(round);
            entry.exposure(round > 1);
            if v["result"]["type"] == "self" {
                entry.grading = "self"
            } else {
                entry.correct = Some(u64::from(v["result"]["correct"] == true));
            }
            out.push(entry);
        }
        Ok(())
    }
}

fn target(tx: &Connection, user: &str, goal: Goal) -> Result<Option<f64>, Error> {
    let target=tx.query_row(
            "SELECT exam_target_score FROM learner_language_profiles WHERE user_id=?1 AND language=?2 AND study_goal=?3",
            params![user,goal.language().code(),goal.code()],|row|row.get::<_,Option<f64>>(0)
        ).optional()?.ok_or(Error::Stale)?;
    check(target.is_none_or(|n| n.is_finite() && n >= 0.0))?;

    Ok(target)
}

impl Catalog {
    /// Only the bundled catalog supplies keys and criteria. An older round may
    /// be replayed, never overwritten or regraded against a new task.
    pub fn submit_exam(
        &self,
        path: &Path,
        user: &str,
        goal: Goal,
        mut request: Value,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let rules = &self.evidence;
        if request["response"]["type"] == "reflection" {
            for (key, limit) in [("text", 6000), ("improvement", 400)] {
                let v = text(&request["response"][key])?.trim();
                check(!v.is_empty() && v.encode_utf16().count() <= limit)?;
                request["response"][key] = json!(v);
            }
        }
        rules.validate("examCommand", &request)?;
        let id = text(&request["itemId"])?;
        let round = u32::try_from(number(&request["round"])?).map_err(|_| Error::Invalid)?;
        let response = &request["response"];
        self.checked_write(path, user, |db| {
            target(db, user, goal)?;
            let read = || {
                db.query_row(
                    "SELECT receipt_json FROM exam_attempts
                 WHERE user_id=?1 AND goal=?2 AND item_id=?3 AND round=?4",
                    params![user, goal.code(), id, round],
                    |r| r.get::<_, String>(0),
                )
                .optional()
            };
            if let Some(raw) = read()? {
                let prior = rules.receipt(goal, id, round, raw)?;
                if prior["response"] != *response {
                    return Err(Error::Stale);
                }
                return Ok(prior);
            }
            let last: u32 = db.query_row(
                "SELECT coalesce(max(round),0) FROM exam_attempts
                 WHERE user_id=? AND goal=? AND item_id=?",
                params![user, goal.code(), id],
                |r| r.get(0),
            )?;
            if last.checked_add(1) != Some(round) {
                return Err(Error::Stale);
            }
            let q = rules
                .questions
                .iter()
                .find(|q| q["item"]["id"] == id && q["item"]["goal"] == goal.code())
                .ok_or(Error::Stale)?;
            let item = &q["item"];
            let result = match (text(&item["kind"])?, text(&response["type"])?) {
                ("objective", "choice") => json!({
                    "type":"key","answerIndex":q["answerIndex"],"basis":q["basis"],
                    "correct":response["index"]==q["answerIndex"]
                }),
                ("reflective", "reflection") => {
                    let i = number(&response["criterion"])? as usize;
                    json!({"type":"self","basis":item["criteria"][i]})
                }
                _ => return Err(Error::Invalid),
            };
            let receipt = json!({
                "item":item,"round":round,"answeredAt":crate::desktop::timestamp(ms)?,
                "response":response,"result":result
            });
            crate::desktop::changed(db.execute(
                "INSERT INTO exam_attempts(user_id,goal,item_id,round,receipt_json)
                 VALUES(?,?,?,?,?)",
                params![user, goal.code(), id, round, receipt.to_string()],
            )?)?;
            let saved = rules.receipt(goal, id, round, read()?.ok_or(Error::Invalid)?)?;
            check(saved == receipt)?;
            Ok(saved)
        })
    }
}

impl Catalog {
    pub fn exam_board(&self, path: &Path, user: &str, goal: Goal) -> Result<Value, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let target = target(&tx, user, goal)?;
        let mut stmt=tx.prepare(
            "SELECT item_id,round,receipt_json FROM exam_attempts a WHERE user_id=?1 AND goal=?2
             AND round=(SELECT MAX(round) FROM exam_attempts WHERE user_id=?1 AND goal=?2 AND item_id=a.item_id)
             ORDER BY item_id")?;
        let mut rows = stmt.query(params![user, goal.code()])?;
        let mut latest = Vec::new();
        while let Some(row) = rows.next()? {
            latest.push(self.evidence.receipt(
                goal,
                &row.get::<_, String>(0)?,
                row.get(1)?,
                row.get(2)?,
            )?);
        }
        let items: Vec<_> = self
            .evidence
            .questions
            .iter()
            .map(|q| &q["item"])
            .filter(|item| item["goal"] == goal.code())
            .collect();
        check(!items.is_empty())?;
        let target = target.map(|n| {
            if n.fract() == 0.0 {
                json!(n as u64)
            } else {
                json!(n)
            }
        });
        Ok(json!({"goal":goal,"target":target,"items":items,"latest":latest}))
    }
    pub fn exam_review(
        &self,
        path: &Path,
        user: &str,
        goal: Goal,
        id: &str,
        round: u32,
    ) -> Result<Value, PrepareError> {
        // Old rounds stay reviewable when the learner switches goals.
        let raw=self.checked_reader(path)?.query_row(
            "SELECT receipt_json FROM exam_attempts WHERE user_id=?1 AND goal=?2 AND item_id=?3 AND round=?4",
            params![user,goal.code(),id,round],|r|r.get(0)
        ).optional()?.ok_or(Error::Stale)?;
        Ok(self.evidence.receipt(goal, id, round, raw)?)
    }
}
