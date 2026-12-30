use super::*;
use crate::desktop::changed;
use rusqlite::{OptionalExtension, Transaction};

// Serialize in Zod field order so the Gateway can replay the same request byte for byte.
fn canonical_request(rules: &Resources, input: &Value) -> Result<Value, Error> {
    rules.validate("request", input)?;
    let mut request = json!({"requestId":input["requestId"],"mode":input["mode"]});
    if input["mode"] == "check" {
        if let Some(id) = input.get("repeatPaperId") {
            request["repeatPaperId"] = id.clone();
        }
    } else if let Some(syllabus) = input.get("syllabus") {
        request["syllabus"] = coverage::canonical(syllabus)?;
        request["coverageToken"] = input["coverageToken"].clone();
    } else {
        request["origins"] = input["origins"].clone();
        if let Some(token) = input.get("practiceToken") {
            request["practiceToken"] = token.clone();
            if let Some(day) = input.get("practiceDay") {
                request["practiceDay"] = day.clone();
            }
        }
    }
    Ok(request)
}

fn select_origins(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    request: &Value,
    now: i64,
) -> Result<Vec<Value>, Error> {
    if request["mode"] == "check" {
        check(lang == Language::En)?;
        return reading_check::select(rules, db, user, request.get("repeatPaperId"), now);
    }
    if let Some(syllabus) = request.get("syllabus") {
        let report = coverage::evaluate(rules, db, user, lang, syllabus)?.data;
        if report["token"] != request["coverageToken"] || report["missing"] != 0 {
            return Err(Error::Stale);
        }
        let mut origins = Vec::new();
        for row in array(&report["rows"])? {
            origins.extend(
                array(&row["matches"])?
                    .iter()
                    .map(|item| item["originId"].clone()),
            );
        }
        return Ok(origins);
    }
    let origins = array(&request["origins"])?;
    if let Some(token) = request.get("practiceToken") {
        let preview;
        let plan = if let Some(day) = request.get("practiceDay") {
            preview = recommend::today(rules, db, user, lang, now)?;
            if preview["day"] != *day || preview["result"]["state"] != "suggested" {
                return Err(Error::Stale);
            }
            &preview["result"]["plan"]
        } else {
            preview = recommend::next(rules, db, user, lang, now)?;
            &preview["plan"]
        };
        if plan["status"] != "ready"
            || plan["token"] != *token
            || array(&plan["items"])?
                .iter()
                .map(|item| &item["originId"])
                .ne(origins.iter())
        {
            return Err(Error::Stale);
        }
    }
    Ok(origins.to_vec())
}

pub(super) fn open(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    input: Value,
    now: i64,
    retry: bool,
) -> Result<Value, Error> {
    let request = canonical_request(rules, &input)?;
    let request_id = text(&request["requestId"])?;
    let mode = text(&request["mode"])?;
    let request_json = request.to_string();
    let code = lang.code();
    let previous: Option<(String,String)> = db.query_row(
        "SELECT id,request_json FROM assessment_papers WHERE user_id=?1 AND language=?2 AND request_id=?3",
        params![user,code,request_id], |r|Ok((r.get(0)?,r.get(1)?))
    ).optional()?;
    let id = if let Some((id, stored)) = previous {
        // A later correction must not change a previously frozen paper.
        if stored != request_json {
            return Err(Error::Stale);
        }
        id
    } else {
        // A displayed miss may have been corrected or excluded in another window.
        // Revalidate before freezing, in this same write transaction. An already
        // frozen request above only replays the existing paper.
        if retry {
            let report = recommend::stages(rules, db, user, lang)?;
            if !array(&report["groups"])?
                .iter()
                .any(|g| g["retry"] == request)
            {
                return Err(Error::Stale);
            }
        }
        let origins = select_origins(rules, db, user, lang, &request, now)?;
        let id = format!("paper_{}", hash((user, lang, request_id))?);
        changed(db.execute(
            "INSERT INTO assessment_papers(id,user_id,language,request_id,request_json,mode,opened_at,scorer)
             VALUES(?1,?2,?3,?4,?5,?6,?7,'objective-v1')",
            params![id,user,code,request_id,request_json,mode,timestamp(now)?],
        )?)?;
        // A repeat deliberately uses the original approved versions, even after a revision.
        let repeat = request.get("repeatPaperId").is_some();
        let mut freeze = db.prepare(
            "INSERT INTO assessment_paper_items(paper_id,ordinal,user_id,language,origin_id)
             SELECT ?1,?2,o.user_id,o.language,o.id FROM assessment_origins o
             JOIN assessment_versions v ON v.id=o.version_id AND v.user_id=o.user_id AND v.language=o.language
             WHERE o.user_id=?3 AND o.language=?4 AND o.id=?5 AND v.state='approved'
             AND (?6 OR NOT EXISTS (SELECT 1 FROM assessment_origins newer
               WHERE newer.user_id=o.user_id AND newer.language=o.language AND newer.source_key=o.source_key
               AND newer.external_id=o.external_id AND newer.revision>o.revision))"
        )?;
        let mut seen = HashSet::new();
        for (ordinal, origin) in origins.iter().enumerate() {
            let origin = text(origin)?;
            if !seen.insert(origin)
                || freeze.execute(params![id, ordinal as i64, user, code, origin, repeat])? != 1
            {
                return Err(Error::Stale);
            }
        }
        id
    };
    // The snapshot verifies source identities, distinct stems and the paper mode
    // before commit, and projects only the fields visible to the learner.
    let paper = views::detail(rules, db, user, lang, &id)?;
    Ok(json!({"request":request,"paper":paper}))
}

pub(super) fn answer(
    rules: &Resources,
    db: &Transaction<'_>,
    user: &str,
    lang: Language,
    id: &str,
    mut input: Value,
    submit_at: Option<i64>,
) -> Result<Value, Error> {
    use crate::desktop::activity;
    // The caller supplies answers only. Results and submission time belong to the host.
    rules.validate("draft", &input)?;
    let (paper, items) = views::load(rules, db, user, lang, id)?;
    if let Some(saved) = &paper.answers {
        if paper.submitted_at.is_some() == submit_at.is_some()
            && saved["revision"] == input["revision"]
            && saved["answers"] == input["answers"]
            && saved["assistance"] == input["assistance"]
        {
            return views::detail(rules, db, user, lang, id);
        }
        if saved["assistance"] == "assisted" && input["assistance"] != "assisted" {
            return Err(Error::Stale);
        }
    }
    if paper.submitted_at.is_some() || paper.summary["revision"] != input["revision"] {
        return Err(Error::Stale);
    }
    let revision = input["revision"].as_i64().ok_or(Error::Invalid)?;
    if let Some(ms) = submit_at {
        let answers = array(&input["answers"])?;
        check(answers.len() == items.len() && ms >= millis(&paper.opened_at)?)?;
        let results = items
            .iter()
            .zip(answers)
            .map(|(item, answer)| item.grade(text(answer)?, lang))
            .collect::<Result<Vec<_>, _>>()?;
        input["results"] = json!(results);
        rules.validate("submission", &input)?;
        let iso = timestamp(ms)?;
        let date = DateTime::from_timestamp_millis(ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        changed(db.execute(
            "UPDATE assessment_papers SET submission_json=?1,submitted_at=?2,draft_json=NULL,revision=revision+1
             WHERE user_id=?3 AND language=?4 AND id=?5 AND revision=?6 AND submitted_at IS NULL",
            params![input.to_string(),iso,user,lang.code(),id,revision],
        )?)?;
        activity::record(
            db,
            user,
            lang.code(),
            date,
            &iso,
            activity::Kind::Assessment(items.len() as u32),
            None,
        )?;
    } else {
        changed(db.execute(
            "UPDATE assessment_papers SET draft_json=?1,revision=revision+1
             WHERE user_id=?2 AND language=?3 AND id=?4 AND revision=?5 AND submitted_at IS NULL",
            params![input.to_string(), user, lang.code(), id, revision],
        )?)?;
    }
    // Revalidate the persisted snapshot before committing either the paper or its activity.
    views::detail(rules, db, user, lang, id)
}
