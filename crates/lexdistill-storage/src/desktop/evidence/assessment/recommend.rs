use super::*;
use indexmap::IndexMap;

struct Candidate {
    rank: u8,
    rate: f64,
    id: String,
    plan: Value,
}

fn reason(group: &Value) -> Result<&str, Error> {
    let stage = &group["stage"];
    if let (Some(miss), Some(latest)) = (
        group["followUp"]["lastMissAt"].as_str(),
        stage["latestAt"].as_str(),
    ) && miss >= latest
    {
        return Ok("recheck");
    }
    match group["transfer"]["state"].as_str() {
        Some("practice") => Ok("transfer-practice"),
        Some("collect") => Ok("transfer"),
        _ => text(&stage["state"]),
    }
}

// The same evidence and clock identify a retry across refreshes and windows.
// Include the most recent submission time (via eligibleAt) so an early attempt
// can never be reused as the next spaced attempt.
pub(super) fn stages(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
) -> Result<Value, Error> {
    let mut entries = Vec::new();
    rules.assessment(db, user, lang, &mut entries)?;
    entries.sort_unstable_by(|a, b| b.day.cmp(&a.day).then(a.reference.cmp(&b.reference)));
    let mut groups = groups::summarize(&entries, rules.minimum)?;
    for group in &mut groups {
        let next = &group["followUp"]["next"];
        if next.is_null() {
            continue;
        }
        let key = hash(("retry-v1", user, lang, next))?;
        let id = format!("retry-{key}");
        group["retry"] = if group["task"]["kind"] == "bundled" {
            json!({"requestId":id, "mode":"check", "repeatPaperId":next["paperId"]})
        } else {
            json!({"requestId":id, "mode":"practice", "origins":[next["originId"]]})
        };
    }
    Ok(json!({"userId":user, "language":lang, "minimum":rules.minimum, "groups":groups}))
}

fn plan(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: &str,
    daily: bool,
) -> Result<Value, Error> {
    let mut entries = Vec::new();
    let exposure = rules.scan(db, user, lang, Output::History(&mut entries))?;
    let mut groups = groups::summarize(&entries, rules.minimum)?;
    groups.retain(|g| {
        g["task"]["kind"] != "bundled" && (!daily || g["conditions"]["soloNew"]["total"] != 0)
    });
    if groups.is_empty() {
        return Ok(Value::Null);
    }
    // Keep the first current origin per material, in the same order as the library.
    let mut pools: HashMap<String, IndexMap<String, Value>> = HashMap::new();
    library::current(rules, db, user, lang, |q, _| {
        if q.state == "approved" && !exposure.opened.contains(&q.material) {
            let c = &q.content;
            let id = json!([c["skillId"], q.kind, c["type"], c["level"]]).to_string();
            pools.entry(id).or_default().entry(q.material).or_insert_with(||json!({
                "originId":q.origin,"externalId":q.external,"revision":q.revision,"label":q.source["label"]
            }));
        }
        Ok(())
    })?;
    let mut candidates = Vec::new();
    for g in groups {
        let why = reason(&g)?;
        if why == "reproduced" {
            continue;
        }
        let task = &g["task"];
        let stage = &g["stage"];
        let transfer = &g["transfer"];
        let id = json!([g["skillId"], task["kind"], task["type"], task["level"]]).to_string();
        let checking = matches!(why, "transfer" | "transfer-practice");
        let mut pool = pools.remove(&id).unwrap_or_default();
        if checking {
            pool.retain(|k, _| !exposure.archived.contains_key(k));
        }
        let available = pool.len();
        let mut eligible = if stage["state"] == "retest" {
            Some(timestamp(millis(text(&stage["latestAt"])?)? + DAY)?)
        } else {
            None
        };
        if transfer["state"] == "collect" {
            eligible = eligible.max(Some(text(&transfer["eligibleAt"])?.to_owned()));
        }
        let status = if available < rules.minimum {
            "short"
        } else if eligible.as_deref().is_some_and(|s| s > now) {
            "waiting"
        } else {
            "ready"
        };
        let ready = status == "ready";
        let items: Vec<_> = pool
            .into_values()
            .take(if ready { rules.minimum } else { 0 })
            .collect();
        let recent = if checking {
            &transfer["recent"]
        } else {
            &stage["recent"]
        };
        let mut plan = json!({"skillId":g["skillId"],"kind":task["kind"],"type":task["type"],"level":task["level"],
            "reason":why,"recent":recent,"eligibleAt":eligible,"status":status,"available":available,"items":items});
        // The token binds both the evidence and the public preview, before adding the token itself.
        plan["token"] = if ready {
            json!(hash((
                "practice-plan-v3",
                user,
                lang,
                stage,
                &g["followUp"],
                transfer,
                &plan
            ))?)
        } else {
            Value::Null
        };
        let rank = *rules.priority.get(why).ok_or(Error::Invalid)? + if ready { 0 } else { 10 };
        let rate = number(&recent["correct"])? as f64 / number(&recent["total"])?.max(1) as f64;
        candidates.push(Candidate {
            rank,
            rate,
            id,
            plan,
        });
    }
    let collator = groups::collator()?;
    Ok(candidates
        .into_iter()
        .min_by(|a, b| {
            a.rank
                .cmp(&b.rank)
                .then(a.rate.total_cmp(&b.rate))
                .then_with(|| collator.compare(&a.id, &b.id))
        })
        .map_or(Value::Null, |c| c.plan))
}

pub(super) fn next(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Value, Error> {
    let data = json!({"userId":user,"language":lang,"plan":plan(rules,db,user,lang,&timestamp(now)?,false)?});
    rules.validate("next", &data)?;
    Ok(data)
}

fn slot(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    day: &str,
    now: &str,
) -> Result<Value, Error> {
    let mut query=db.prepare("SELECT * FROM assessment_papers WHERE user_id=?1 AND language=?2 AND mode='practice'
        AND (submitted_at IS NULL OR submitted_at LIKE ?3 || '%') AND json_type(request_json,'$.practiceToken')='text'
        ORDER BY (submitted_at IS NULL) DESC,submitted_at DESC,opened_at DESC,id DESC LIMIT 1")?;
    let mut rows = query.query(params![user, lang.code(), day])?;
    if let Some(row) = rows.next()? {
        let (paper, items) = snapshot(rules, row, &mut db.prepare(PAPER_ITEMS)?, user, lang)?;
        if paper.submitted_at.is_none() {
            return Ok(json!({"state":"resume","paperId":paper.id}));
        }
        let saved = paper.answers.ok_or(Error::Invalid)?;
        let mut total = 0;
        let mut correct = 0;
        for (i, q) in items.iter().enumerate() {
            if q.state == "approved" {
                total += 1;
                correct += i32::from(saved["results"][i] == true);
            }
        }
        return Ok(
            json!({"state":"submitted","paperId":paper.id,"assistance":saved["assistance"],"total":total,"correct":correct}),
        );
    }
    let mut plan = plan(rules, db, user, lang, now, true)?;
    if plan.is_null() {
        return Ok(json!({"state":"none"}));
    }
    if let Some(token) = plan["token"].as_str() {
        plan["token"] = json!(hash(("today-practice-v1", day, token))?);
    }
    Ok(json!({"state":"suggested","plan":plan}))
}

pub(super) fn today(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Value, Error> {
    check(db.query_row("SELECT EXISTS(SELECT 1 FROM learner_language_profiles l JOIN learner_profiles p USING(user_id)
        WHERE l.user_id=?1 AND l.language=?2 AND p.target_language=?2)",params![user,lang.code()],|r|r.get(0))?)?;
    let time = timestamp(now)?;
    let date = day(&time)?;
    let result = slot(rules, db, user, lang, &date, &time)?;
    let data = json!({"userId":user,"language":lang,"day":date,"result":result});
    rules.validate("today", &data)?;
    Ok(data)
}
