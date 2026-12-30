use super::*;
use indexmap::IndexMap;
use rusqlite::Row;

const CURRENT: &str = "SELECT o.id AS origin_id,o.version_id,o.source_key,o.external_id,o.revision,o.provenance_json,o.created_at,
        v.material_key,v.item_key,v.skill_id,v.content_json,v.state FROM assessment_origins o
        LEFT JOIN assessment_versions v ON o.version_id=v.id AND v.user_id=?1 AND v.language=?2
        WHERE o.user_id=?1 AND o.language=?2 AND NOT EXISTS(
            SELECT 1 FROM assessment_origins newer WHERE newer.user_id=o.user_id AND newer.language=o.language
            AND newer.source_key=o.source_key AND newer.external_id=o.external_id AND newer.revision>o.revision)";
const LATEST: &str = "ORDER BY o.created_at DESC,o.id DESC";

// Approval and independent review must select the same origin. A single
// decision should not deserialize the entire bank under the write lock.
pub(super) fn ai_version(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
    now: i64,
) -> Result<(Item, Value), Error> {
    let mut query = db.prepare(&format!("{CURRENT} AND o.version_id=?3 {LATEST}"))?;
    let mut rows = query.query(params![user, lang.code(), id])?;
    while let Some(row) = rows.next()? {
        let item = Item::load(rules, row, user, lang)?;
        if item.kind == "ai" {
            check(!item.source["evidence"].is_null())?;
            let mut states = HashMap::from([(id.to_owned(), Value::Null)]);
            blind_states(rules, db, user, lang, now, &mut states)?;
            return Ok((item, states.remove(id).ok_or(Error::Invalid)?));
        }
    }
    Err(Error::Stale)
}

pub(super) fn current(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    mut accept: impl FnMut(Item, String) -> Result<(), Error>,
) -> Result<(), Error> {
    let mut query = db.prepare(&format!("{CURRENT} {LATEST}"))?;
    let mut rows = query.query(params![user, lang.code()])?;
    while let Some(row) = rows.next()? {
        let item = Item::load(rules, row, user, lang)?;
        if item.kind != "bundled" {
            accept(item, row.get("created_at")?)?;
        }
    }
    Ok(())
}

pub(super) fn catalog(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
) -> Result<Value, Error> {
    let counts=db.prepare("SELECT v.item_key,count(*) FROM assessment_papers p
        JOIN assessment_paper_items i ON i.paper_id=p.id AND i.user_id=p.user_id AND i.language=p.language
        JOIN assessment_origins o ON o.id=i.origin_id AND o.user_id=p.user_id AND o.language=p.language
        JOIN assessment_versions v ON v.id=o.version_id AND v.user_id=p.user_id AND v.language=p.language
        WHERE p.user_id=?1 AND p.language=?2 AND p.submitted_at IS NOT NULL GROUP BY v.item_key")?
        .query_map(params![user,lang.code()],|r| Ok((r.get::<_,String>(0)?,r.get::<_,u32>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_,_>>>()?;
    let mut versions = IndexMap::new();
    current(rules, db, user, lang, |mut q, at| {
        q.source
            .as_object_mut()
            .ok_or(Error::Invalid)?
            .remove("evidence");
        let item=versions.entry(q.version.clone()).or_insert_with(||json!({
            "versionId":q.version,"type":q.content["type"],"state":q.state,"skillId":q.content["skillId"],
            "level":q.content["level"],"practiceCount":counts.get(&q.key).copied().unwrap_or(0),
            "itemKey":q.key,"materialKey":q.material,"origins":[]}));
        item["origins"].as_array_mut().ok_or(Error::Invalid)?.push(json!({
            "id":q.origin,"externalId":q.external,"revision":q.revision,"createdAt":at,"provenance":q.source}));
        Ok(())
    })?;
    let data =
        json!({"userId":user,"language":lang,"items":versions.into_values().collect::<Vec<_>>()});
    rules.validate("library", &data)?;
    Ok(data)
}

fn model_status(rules: &Resources, row: &Row<'_>, now: i64) -> Result<Value, Error> {
    let status = row.get::<_, String>("status")?;
    let start = row.get::<_, String>("started_at")?;
    let expired =
        status == "running" && millis(&start)? <= now.saturating_sub(rules.model_request_limit_ms);
    let data = json!({"requestId":row.get::<_,String>("request_id")?,"action":row.get::<_,String>("action")?,
        "startedAt":start,"finishedAt":row.get::<_,Option<String>>("finished_at")?,
        "status":if expired {"unconfirmed"}else{&status}});
    rules.validate("modelStatus", &data)?;
    Ok(data)
}

pub(super) fn status(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
    now: i64,
) -> Result<Value, Error> {
    let mut query = db.prepare(
        "SELECT request_id,action,status,started_at,finished_at FROM assessment_model_requests
        WHERE user_id=?1 AND language=?2 AND request_id=?3",
    )?;
    let mut rows = query.query(params![user, lang.code(), id])?;
    model_status(rules, rows.next()?.ok_or(Error::NotFound)?, now)
}

pub(super) fn blind_states(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
    states: &mut HashMap<String, Value>,
) -> Result<(), Error> {
    let mut query=db.prepare("SELECT request_id,action,status,started_at,finished_at,token,model_id,result_json
            FROM assessment_model_requests WHERE rowid IN (
            SELECT max(rowid) FROM assessment_model_requests WHERE user_id=?1 AND language=?2 AND action='questions'
            AND token IN (SELECT value FROM json_each(?3)) GROUP BY token)")?;
    let ids = json!(states.keys().collect::<Vec<_>>()).to_string();
    let mut rows = query.query(params![user, lang.code(), ids])?;
    while let Some(row) = rows.next()? {
        let token = row.get::<_, String>("token")?;
        let status = model_status(rules, row, now)?;
        let state = if status["status"] == "completed" {
            let receipt = rules.parse("blind", row.get("result_json")?)?;
            check(
                receipt["versionId"] == token
                    && receipt["requestId"] == status["requestId"]
                    && receipt["modelId"] == row.get::<_, String>("model_id")?,
            )?;
            receipt
        } else {
            json!({"requestId":status["requestId"],"verdict":status["status"]})
        };
        states.insert(token, state);
    }
    Ok(())
}

pub(super) fn pending(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Value, Error> {
    let mut items = Vec::new();
    let mut states = HashMap::new();
    current(rules, db, user, lang, |q, at| {
        if q.state == "pending" && q.kind == "ai" {
            states.insert(q.version.clone(), Value::Null);
            let conflict = rules
                .draft_rules
                .conflict(&q.content, &q.source["evidence"], lang)?;
            items.push(json!({"conflict":conflict,"versionId":q.version,"createdAt":at,"provenance":q.source,"content":q.content}));
        }
        Ok(())
    })?;
    if !items.is_empty() {
        blind_states(rules, db, user, lang, now, &mut states)?;
        for item in &mut items {
            item["blind"] = states[text(&item["versionId"])?].clone();
        }
    }
    Ok(json!({"userId":user,"language":lang,"items":items}))
}
