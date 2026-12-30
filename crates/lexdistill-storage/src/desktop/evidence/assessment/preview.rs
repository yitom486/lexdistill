//! Consent previews. Only the aggregate and a revision leave this read transaction.
//! Field order matches the v1 model-task checks immediately before send and accept.
use super::*;
use rusqlite::OptionalExtension;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Preview {
    Coach {
        language: Language,
        paper_id: String,
    },
    Focus {
        language: Language,
        paper_id: String,
        ordinal: usize,
    },
}

fn active(db: &Connection, user: &str, lang: Language) -> Result<Value, Error> {
    let (goal,conversation,score,date)=db.query_row(
      "SELECT t.study_goal,t.conversation_goal,t.exam_target_score,t.exam_date FROM learner_language_profiles t
       JOIN learner_profiles p ON p.user_id=t.user_id AND p.target_language=t.language
       WHERE t.user_id=? AND t.language=?",params![user,lang.code()],
      |r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,Option<f64>>(2)?,r.get::<_,Option<String>>(3)?)))
      .optional()?.ok_or(Error::Stale)?;
    check(score.is_none_or(f64::is_finite))?;
    let score = score.map(|n| {
        if n.fract() == 0.0 {
            json!(n as i64)
        } else {
            json!(n)
        }
    });
    Ok(
        json!({"studyGoal":goal,"conversationGoal":conversation,"examTargetScore":score,"examDate":date}),
    )
}

fn reading(
    rules: &Resources,
    db: &Connection,
    user: &str,
    id: &str,
    goal: &Value,
    now: i64,
) -> Result<(Value, String), Error> {
    let lang = Language::En;
    let (paper, items) = views::load(rules, db, user, lang, id)?;
    check(paper.is_check && paper.submitted_at.is_some())?;
    let saved = paper.answers.ok_or(Error::Invalid)?;
    let profile = profile::read(rules, db, user, lang, now)?;
    let mut total = 0;
    let mut correct = 0;
    for (i, item) in items.iter().enumerate() {
        if item.kind == "bundled"
            && item.state == "approved"
            && item.content["skillId"] == profile["skillId"]
        {
            total += 1;
            correct += i32::from(saved["results"][i] == true);
        }
    }
    check(total > 0)?;
    let mut facts = vec![json!({"key":"round","correct":correct,"total":total})];
    for key in [
        "first",
        "repeat",
        "assisted",
        "unknown",
        "familiar",
        "delayedNew",
        "delayedSame",
    ] {
        let v = &profile[key];
        if number(&v["total"])? != 0 {
            facts.push(json!({"key":key,"correct":v["correct"],"total":v["total"]}));
        }
    }
    let breakdown = (number(&profile["first"]["total"])? != 0).then_some(&profile["breakdown"]);
    let context = json!({"intent":"explain_after_submission","language":lang,"skillId":profile["skillId"],"goal":goal["studyGoal"],
        "assistance":saved["assistance"],"evidence":facts,"breakdown":breakdown});
    let revision = hash((
        "reading-coach-v1",
        user,
        lang,
        goal,
        id,
        &profile["inputVersion"],
        &context,
    ))?;
    Ok((context, revision))
}

fn priority(group: &Value, min: u64) -> Result<&'static str, Error> {
    let weak = |n: u64, c: u64| n >= min && c * 3 < n * 2;
    let follow = &group["followUp"];
    let retries = weak(number(&follow["tested"])?, number(&follow["corrected"])?);
    if retries
        && let (Some(miss), Some(latest)) = (
            follow["lastMissAt"].as_str(),
            group["stage"]["latestAt"].as_str(),
        )
        && miss >= latest
    {
        return Ok("corrected");
    }
    if group["transfer"]["state"] == "practice" {
        return Ok("transfer");
    }
    if group["stage"]["state"] == "practice" {
        return Ok("recent");
    }
    let retained = &group["retention"];
    if weak(number(&retained["total"])?, number(&retained["correct"])?) {
        return Ok("retained");
    }
    Ok(if retries { "corrected" } else { "recent" })
}

fn score(v: &Value) -> Value {
    if v.is_null() {
        Value::Null
    } else {
        json!({"correct":v["correct"],"total":v["total"]})
    }
}
pub(super) fn focus(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    paper_id: &str,
    ordinal: usize,
) -> Result<(Value, String), Error> {
    check(!paper_id.trim().is_empty() && ordinal < 50)?;
    let target = json!({"paperId":paper_id,"ordinal":ordinal});
    let track = active(db, user, lang)?;
    let mut entries = Vec::new();
    rules.assessment(db, user, lang, &mut entries)?;
    let group = groups::summarize(&entries, rules.minimum)?
        .into_iter()
        .find(|g| g["stage"]["example"] == target)
        .ok_or(Error::Stale)?;
    let task = &group["task"];
    let stage = &group["stage"];
    let skill = &group["skillId"];
    let context = json!({"language":lang,"slots":[{"type":task["type"],"skillId":skill,"level":task["level"]}],
       "profile":{"kind":task["kind"],"stage":stage["state"],"priority":priority(&group,rules.minimum as u64)?,
        "independent":score(&group["conditions"]["soloNew"]),"recent":score(&stage["recent"]),"earlier":score(&stage["earlier"]),
        "corrected":{"correct":group["followUp"]["corrected"],"total":group["followUp"]["tested"]},
        "retained":score(&group["retention"]),"transfer":score(&group["transfer"]["recent"])}});
    let mut evidence = Vec::new();
    for e in entries {
        if e.skill_id != *skill || json!(e.task) != *task {
            continue;
        }
        let t = e.target.ok_or(Error::Invalid)?;
        evidence.push(json!({"source":e.source,"ref":e.reference,"skillId":e.skill_id,"day":e.day,
          "target":{"versionId":t.version_id,"originId":t.origin_id,"paperId":t.paper_id,"ordinal":t.ordinal,"openedAt":t.opened_at,"submittedAt":t.submitted_at,"archived":t.archived},
          "round":e.round,"seen":e.seen,"assistance":e.assistance,"task":task,"newMaterial":e.new_material,
          "grading":e.grading,"correct":e.correct,"total":e.total}));
    }
    check(!evidence.is_empty())?;
    let revision = hash((
        "focus-v1",
        json!({"userId":user,"language":lang}),
        track,
        target,
        &context,
        evidence,
    ))?;
    Ok((context, revision))
}

impl Catalog {
    pub(in crate::desktop) fn coach_preview(
        &self,
        path: &Path,
        user: &str,
        query: Preview,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let (kind, lang, paper_id, ordinal) = match query {
            Preview::Coach { language, paper_id } => ("coach", language, paper_id, None),
            Preview::Focus {
                language,
                paper_id,
                ordinal,
            } => ("focus", language, paper_id, Some(ordinal)),
        };
        let (context, revision) = if let Some(i) = ordinal {
            focus(&self.evidence, &tx, user, lang, &paper_id, i)?
        } else {
            check(lang == Language::En && !paper_id.trim().is_empty())?;
            let track = active(&tx, user, lang)?;
            reading(&self.evidence, &tx, user, &paper_id, &track, now)?
        };
        Ok(
            json!({"operation":"studyPreviewEvidence","userId":user,"language":lang,"kind":kind,"paperId":paper_id,
           "ordinal":ordinal,"context":context,"revision":revision}),
        )
    }
}
