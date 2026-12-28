use super::*;

// The header and the coverage calculation must expand exactly the same slots.
pub(super) fn slots(syllabus: &Value, lang: Language) -> Result<Vec<usize>, Error> {
    check(syllabus["language"] == lang.code())?;
    let mut unique = HashSet::new();
    let mut slots = Vec::new();
    for (i, r) in array(&syllabus["rows"])?.iter().enumerate() {
        check(text(&r["skillId"])?.starts_with(&format!("{}.", prefix(lang))))?;
        check(unique.insert((&r["skillId"], &r["type"], &r["level"])))?;
        let count = number(&r["count"])? as usize;
        check(count <= 50 - slots.len())?;
        slots.extend(std::iter::repeat_n(i, count));
    }
    Ok(slots)
}

pub(super) fn matches(row: &Value, content: &Value) -> bool {
    row["type"] == content["type"]
        && row["skillId"] == content["skillId"]
        && (row["level"].is_null() || row["level"] == content["level"])
}

// Only the metadata needed for matching survives the library scan.
struct Candidate {
    material: String,
    detail: Value,
}

// A slot may displace an earlier match if that slot can use another passage.
// Visit materials, not questions. Multiple stems can share the same passage.
fn reserve<'a>(
    slot: usize,
    slots: &[usize],
    eligible: &'a [Vec<Candidate>],
    owners: &mut HashMap<&'a str, usize>,
    chosen: &mut [Option<&'a Value>],
    visited: &mut HashSet<&'a str>,
) -> bool {
    for item in &eligible[slots[slot]] {
        let key = item.material.as_str();
        if !visited.insert(key) {
            continue;
        }
        if let Some(previous) = owners.get(key).copied()
            && !reserve(previous, slots, eligible, owners, chosen, visited)
        {
            continue;
        }
        owners.insert(key, slot);
        chosen[slot] = Some(&item.detail);
        return true;
    }
    false
}

fn assign(slots: &[usize], eligible: &[Vec<Candidate>]) -> Vec<Vec<Value>> {
    let mut order: Vec<_> = (0..slots.len()).collect();
    order.sort_by_key(|&s| eligible[slots[s]].len());
    let mut chosen = vec![None; slots.len()];
    let mut owners = HashMap::new();
    for slot in order {
        reserve(
            slot,
            slots,
            eligible,
            &mut owners,
            &mut chosen,
            &mut HashSet::new(),
        );
    }
    let mut assigned = vec![Vec::new(); eligible.len()];
    for (&row, selected) in slots.iter().zip(chosen) {
        if let Some(detail) = selected {
            assigned[row].push(detail.clone());
        }
    }
    assigned
}

pub(super) fn canonical(raw: &Value) -> Result<Value, Error> {
    // IPC objects can be reordered. Both tokens and persisted requests use Gateway order.
    let mut rows = Vec::new();
    for row in array(&raw["rows"])? {
        if let Some(level) = row["level"].as_str() {
            check(level.encode_utf16().count() <= 40)?;
        }
        rows.push(
            json!({"skillId":row["skillId"],"type":row["type"],"level":row["level"],
            "count":row["count"],"points":row["points"]}),
        );
    }
    let plain = |name: &str, limit: usize| -> Result<&str, Error> {
        let value = text(&raw[name])?.trim_matches(js_space);
        check(
            !value.is_empty()
                && value.encode_utf16().count() <= limit
                && !value.chars().any(forbidden),
        )?;
        Ok(value)
    };
    Ok(
        json!({"language":raw["language"],"title":plain("title",100)?,"version":plain("version",40)?,
        "source":plain("source",160)?,"materials":raw["materials"],"rows":rows}),
    )
}

pub(super) fn coverage(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    syllabus: &Value,
) -> Result<Value, Error> {
    let slots = slots(syllabus, lang)?;
    let mut rows = array(&syllabus["rows"])?.to_vec();
    let mut total_points = 0;
    for row in &rows {
        total_points += number(&row["count"])? * number(&row["points"])?;
    }
    let opened=db.prepare("SELECT DISTINCT v.material_key FROM assessment_paper_items i
        JOIN assessment_origins o ON o.id=i.origin_id AND o.user_id=i.user_id AND o.language=i.language
        JOIN assessment_versions v ON v.id=o.version_id AND v.user_id=i.user_id AND v.language=i.language
        WHERE i.user_id=?1 AND i.language=?2")?
        .query_map(params![user,lang.code()],|r|r.get(0))?.collect::<rusqlite::Result<HashSet<String>>>()?;
    let mut eligible: Vec<Vec<Candidate>> = rows.iter().map(|_| Vec::new()).collect();
    library::current(rules, db, user, lang, |item, _| {
        let seen = opened.contains(&item.material);
        if item.state == "approved" && (!seen || syllabus["materials"] == "any") {
            for (i, _) in rows
                .iter()
                .enumerate()
                .filter(|(_, r)| matches(r, &item.content))
            {
                let detail = json!({"originId":item.origin,"externalId":item.external,"revision":item.revision,
                    "sourceKind":item.kind,"label":item.source["label"],"level":item.content["level"],"openedBefore":seen});
                eligible[i].push(Candidate {
                    material: item.material.clone(),
                    detail,
                });
            }
        }
        Ok(())
    })?;
    let mut missing = 0;
    for (row, matched) in rows.iter_mut().zip(assign(&slots, &eligible)) {
        let gap = number(&row["count"])? - matched.len() as u64;
        missing += gap;
        row["matches"] = Value::Array(matched);
        row["missing"] = json!(gap);
    }
    let token = hash(("coverage-v1", user, lang, &syllabus, &rows))?;
    let data = json!({"userId":user,"language":lang,"rows":rows,"total":slots.len(),
        "totalPoints":total_points,"missing":missing,"token":token});
    rules.validate("coverage", &data)?;
    Ok(data)
}
