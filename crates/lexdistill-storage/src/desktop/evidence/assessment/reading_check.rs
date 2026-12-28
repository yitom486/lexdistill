use super::*;
use rusqlite::Transaction;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::desktop::evidence) struct ReadingCheck {
    external_id: String,
    content: Value,
}

// Even an unsubmitted import, an excluded version or an archived copy exposes the passage.
pub(super) fn unseen<'a>(
    rules: &'a Resources,
    db: &Connection,
    user: &str,
) -> Result<Vec<&'a ReadingCheck>, Error> {
    // Scan the learner's versions once. There is no material-key index on that table.
    let keys = json!(rules.checks.keys().collect::<Vec<_>>()).to_string();
    let mut query = db.prepare(
        "SELECT value FROM json_each(?2)
         EXCEPT SELECT material_key FROM assessment_versions WHERE user_id=?1 AND language='en'
         EXCEPT SELECT material_key FROM reading_materials WHERE user_id=?1 AND language='en'",
    )?;
    query
        .query_map(params![user, keys], |row| row.get::<_, String>(0))?
        .map(|key| rules.checks.get(&key?).ok_or(Error::Invalid))
        .collect()
}

pub(super) fn select(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    repeat: Option<&Value>,
    now: i64,
) -> Result<Vec<Value>, Error> {
    let (previous, unfinished): (bool, bool) = db.query_row(
        "SELECT count(*)>0, count(*) FILTER (WHERE submitted_at IS NULL)>0
         FROM assessment_papers WHERE user_id=?1 AND language='en' AND mode='check'",
        [user],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if unfinished {
        return Err(Error::Stale);
    }
    if let Some(id) = repeat {
        let (paper, items) = views::load(rules, db, user, Language::En, text(id)?)?;
        check(paper.is_check && paper.submitted_at.is_some())?;
        if items.iter().any(|q| q.state != "approved") {
            return Err(Error::Stale);
        }
        return Ok(items.into_iter().map(|q| Value::String(q.origin)).collect());
    }

    let mut pool = unseen(rules, db, user)?
        .into_iter()
        .map(|q| Ok((hash((user, &q.external_id))?, q)))
        .collect::<Result<Vec<_>, Error>>()?;
    if pool.len() < 3 {
        return Err(Error::Stale);
    }
    pool.sort_unstable_by(|a, b| a.0.cmp(&b.0));

    // Reserve one contradiction and one missing-information item on the first paper.
    // Fill in learner-specific order and retain that order when freezing the items.
    let mut selected = Vec::with_capacity(3);
    if !previous {
        for answer in ["B", "C"] {
            if let Some(i) = pool.iter().position(|(_, q)| q.content["answer"] == answer) {
                selected.push(i);
            }
        }
    }
    for i in 0..pool.len() {
        if selected.len() == 3 {
            break;
        }
        if !selected.contains(&i) {
            selected.push(i);
        }
    }
    selected.sort_unstable();
    let mut changes = Vec::with_capacity(3);
    for i in selected {
        let q = pool[i].1;
        let keys = item::Keys::new(&q.content, user, Language::En)?;
        check(
            rules
                .checks
                .get(&keys.material)
                .is_some_and(|entry| entry.external_id == q.external_id)
                && q.content["skillId"] == rules.reading_skill,
        )?;
        changes.push((q.external_id.clone(), keys));
    }
    item::register(
        rules,
        db,
        user,
        Language::En,
        &rules.check_provenance,
        changes,
        now,
    )
}
