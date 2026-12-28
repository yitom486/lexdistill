use super::*;
use rusqlite::{OptionalExtension, Transaction};

pub(super) fn review(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    input: Value,
    now: i64,
) -> Result<Value, Error> {
    rules.validate("reviewQuestion", &input)?;
    let id = text(&input["versionId"])?;
    let mut selected = None;
    library::current(rules, db, user, lang, |q, _| {
        if selected.is_none() && q.kind == "ai" && q.version == id {
            selected = Some(q);
        }
        Ok(())
    })?;
    let item = selected.ok_or(Error::Invalid)?;
    check(!item.source["evidence"].is_null())?;
    let mut states = HashMap::from([(id.to_owned(), Value::Null)]);
    library::blind_states(rules, db, user, lang, now, &mut states)?;
    let blind = &states[id];
    if blind["verdict"] == "running" {
        return Err(Error::Stale);
    }
    if input["action"] == "approve" {
        check(blind.is_null() || blind["verdict"] == "agree" || blind["verdict"] == "cancelled")?;
        check(rules.draft_rules.conflict(&item, lang)?.is_none())?;
    }
    write(rules, db, user, lang, &item, &input, now)
}

pub(super) fn evidence(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    id: &str,
    input: Value,
    now: i64,
) -> Result<Value, Error> {
    rules.validate("evidenceChange", &input)?;
    let (paper, items) = views::load(rules, db, user, lang, id)?;
    check(paper.submitted_at.is_some())?;
    let item = items
        .get(number(&input["ordinal"])? as usize)
        .ok_or(Error::Invalid)?;
    check(input["versionId"] == item.version)?;
    write(rules, db, user, lang, item, &input, now)
}

fn verify_stem(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    item: &Item,
    restore: bool,
) -> Result<(), Error> {
    let mut current = false;
    let mut conflict = false;
    library::current(rules, db, user, lang, |q, _| {
        if q.key == item.key {
            current |= q.version == item.version;
            if q.state == "approved" {
                if !restore {
                    return Err(Error::Stale);
                }
                conflict |= question_import::signature(&q.content, lang)?
                    != question_import::signature(&item.content, lang)?;
            }
        }
        Ok(())
    })?;
    // A superseded version can still count on its original paper without re-entering the bank.
    if current && conflict {
        return Err(Error::Stale);
    }
    Ok(())
}

fn write(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    item: &Item,
    input: &Value,
    now: i64,
) -> Result<Value, Error> {
    let request = text(&input["requestId"])?;
    let action = text(&input["action"])?;
    let (from, to) = match action {
        "approve" => ("pending", "approved"),
        "reject" => ("pending", "excluded"),
        "dispute" => ("approved", "excluded"),
        "restore" => ("excluded", "approved"),
        _ => return Err(Error::Invalid),
    };
    let code = lang.code();
    let result = json!({"versionId":item.version,"state":to,"requestId":request});
    rules.validate("decision", &result)?;
    let previous:Option<(String,String)>=db.query_row(
        "SELECT action,version_id FROM assessment_reviews WHERE user_id=?1 AND language=?2 AND request_id=?3",
        params![user,code,request],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((saved, id)) = previous {
        if saved != action || id != item.version || item.state != to {
            return Err(Error::Stale);
        }
        return Ok(result);
    }
    if item.state != from {
        return Err(Error::Stale);
    }
    if action == "restore" {
        let last:Option<String>=db.query_row(
            "SELECT action FROM assessment_reviews WHERE user_id=?1 AND language=?2 AND version_id=?3 ORDER BY rowid DESC LIMIT 1",
            params![user,code,item.version], |r|r.get(0)).optional()?;
        check(last.as_deref() == Some("dispute"))?;
    }
    if to == "approved" {
        verify_stem(rules, db, user, lang, item, action == "restore")?;
    }
    crate::desktop::changed(db.execute(
        "UPDATE assessment_versions SET state=?1 WHERE user_id=?2 AND language=?3 AND id=?4 AND state=?5",
        params![to,user,code,item.version,from])?)?;
    crate::desktop::changed(db.execute(
        "INSERT INTO assessment_reviews(user_id,language,request_id,version_id,action,created_at)
         VALUES(?1,?2,?3,?4,?5,?6)",
        params![user, code, request, item.version, action, timestamp(now)?],
    )?)?;
    Ok(result)
}
