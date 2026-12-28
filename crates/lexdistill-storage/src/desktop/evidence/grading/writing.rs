use super::*;
use std::collections::BTreeMap;

// Field order is the canonical legacy order. The fingerprint covers every submitted field,
// including model, runtime and optional effort. It is derived here, never trusted from the UI.
#[derive(Serialize)]
pub(in crate::desktop::evidence) struct WritingMeta<'a> {
    pub graded_at: &'a str,
    pub language: &'a str,
    pub model_id: &'a str,
    pub request_id: &'a str,
    pub rubric_version: &'a str,
    pub skill_id: &'a str,
    pub user_id: &'a str,
}

impl WritingMeta<'_> {
    pub fn digest(&self, fingerprint: &str, raw: &str) -> Result<String, Error> {
        check(
            self.rubric_version == "textbook-grade-v1"
                && timestamp(millis(self.graded_at)?)? == self.graded_at
                && !self.model_id.trim().is_empty(),
        )?;
        hash(json!({"fingerprint":fingerprint,"gradeJson":raw,"meta":self}))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Writing {
    request_id: String,
    language: Language,
    input: BTreeMap<String, String>,
    action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "step",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Claim,
    Release,
    Stage {
        result: Value,
        graded_at: String,
        model_id: String,
        skill_id: String,
        rubric_version: String,
    },
    Recover,
}

impl Writing {
    fn field(&self, key: &str) -> Result<&str, Error> {
        self.input
            .get(key)
            .map(String::as_str)
            .ok_or(Error::Invalid)
    }
    fn validate(&self, rules: &Resources, grade: &Value) -> Result<(), Error> {
        rules.validate("grade", grade)?;
        let score = number(&grade["score"])?;
        check(
            grade["questionId"] == self.field("questionId")?
                && grade["userSubmission"] == self.field("userSubmission")?
                && grade["isCorrect"] == (score >= 80)
                && grade["mistakeRecorded"] == (score < 80),
        )
    }
    pub(super) fn apply(
        &self,
        rules: &Resources,
        tx: &Transaction<'_>,
        user: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        let id = self.request_id.as_str();
        let language = self.language.code();
        let skill = self.field("testedSkillId")?;
        check(
            !id.is_empty()
                && id.len() <= 64
                && self.input.get("requestId").is_none_or(|x| x == id)
                && self.input.get("language").is_none_or(|x| x == language)
                && !self.field("prompt")?.trim().is_empty()
                && !self.field("questionId")?.is_empty()
                && !self.field("userSubmission")?.trim().is_empty()
                && self.field("userSubmission")?.encode_utf16().count() <= 20000,
        )?;
        let fingerprint = hash(json!({"input":self.input,"language":language}))?;
        let reply = |state: &str, result: Option<Value>| json!({"kind":"writing","requestId":id,"language":language,"state":state,"result":result});
        let existing=tx.query_row("SELECT fingerprint,grade_json,completed FROM writing_receipts WHERE user_id=? AND request_id=?",
            [user,id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,i64>(2)?))).optional()?;
        if existing.as_ref().is_some_and(|row| row.0 != fingerprint) {
            return Err(Error::Stale);
        }
        let key = [user, id, &fingerprint];
        match &self.action {
            Action::Claim => {
                if existing.is_some() {
                    return Ok(reply("pending", None));
                }
                check(
                    !self.field("model")?.trim().is_empty()
                        && !skill.trim().is_empty()
                        && skill.encode_utf16().count() <= 256
                        && !skill.contains('\0'),
                )?;
                changed(tx.execute(
                    "INSERT INTO writing_receipts(user_id,request_id,fingerprint) VALUES(?,?,?)",
                    key,
                )?)?;
                Ok(reply("claimed", None))
            }
            Action::Release => {
                tx.execute("DELETE FROM writing_receipts WHERE user_id=? AND request_id=? AND fingerprint=? AND grade_json IS NULL AND completed=0",key)?;
                Ok(reply("released", None))
            }
            Action::Stage {
                result,
                graded_at,
                model_id,
                skill_id,
                rubric_version,
            } => {
                self.validate(rules, result)?;
                check(self.field("model")? == model_id && skill == skill_id)?;
                let meta = WritingMeta {
                    user_id: user,
                    request_id: id,
                    language,
                    skill_id,
                    model_id,
                    graded_at,
                    rubric_version,
                };
                let raw = result.to_string();
                let digest = meta.digest(&fingerprint, &raw)?;
                changed(tx.execute("UPDATE writing_receipts SET grade_json=? WHERE user_id=? AND request_id=? AND fingerprint=? AND grade_json IS NULL AND completed=0",
                 [&raw[..],user,id,&fingerprint])?)?;
                changed(tx.execute("INSERT INTO writing_grade_context(user_id,request_id,language,skill_id,graded_at,model_id,rubric_version,integrity_hash)
                    VALUES(?,?,?,?,?,?,?,?)",[user,id,language,skill,graded_at,model_id,rubric_version,&digest])?)?;
                Ok(reply("staged", None))
            }
            Action::Recover => {
                let Some((_, raw, completed)) = existing else {
                    return Ok(reply("absent", None));
                };
                let Some(raw) = raw else {
                    return Ok(reply("pending", None));
                };
                let grade: Value = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
                self.validate(rules, &grade)?;
                let mut stmt = tx.prepare(
                    "SELECT * FROM writing_grade_context WHERE user_id=? AND request_id=?",
                )?;
                let mut rows = stmt.query([user, id])?;
                // Pre-context receipts can still be replayed but do not contribute to practice evidence.
                if let Some(c) = rows.next()? {
                    let at: String = c.get("graded_at")?;
                    let rubric: String = c.get("rubric_version")?;
                    let model = self.field("model")?;
                    let meta = WritingMeta {
                        user_id: user,
                        request_id: id,
                        language,
                        skill_id: skill,
                        model_id: model,
                        graded_at: &at,
                        rubric_version: &rubric,
                    };
                    check(
                        c.get::<_, String>("language")? == language
                            && c.get::<_, String>("skill_id")? == skill
                            && c.get::<_, String>("model_id")? == model
                            && c.get::<_, String>("integrity_hash")?
                                == meta.digest(&fingerprint, &raw)?,
                    )?;
                }
                check(matches!(completed, 0 | 1))?;
                if completed == 0 {
                    if grade["mistakeRecorded"] == true {
                        let prompt = self.field("prompt")?;
                        let q = json!({"id":grade["questionId"],"type":"TRANSLATION","prompt":prompt,
                         "content":self.input.get("contextSentence").map(String::as_str).unwrap_or(prompt),
                         "correctAnswer":grade["correctAnswer"],"explanation":grade["explanation"],"testedSkillId":skill,"difficultyTier":3});
                        let now = timestamp(ms)?;
                        let day = DateTime::from_timestamp_millis(ms)
                            .ok_or(Error::Invalid)?
                            .date_naive();
                        Progress {
                            user,
                            language: self.language,
                            day,
                            now: &now,
                        }
                        .record_mistake(
                            tx,
                            &q,
                            self.field("userSubmission")?,
                            &grade,
                        )?;
                    }
                    changed(tx.execute("UPDATE writing_receipts SET completed=1 WHERE user_id=? AND request_id=? AND fingerprint=? AND completed=0",key)?)?;
                }
                Ok(reply("completed", Some(grade)))
            }
        }
    }
}
