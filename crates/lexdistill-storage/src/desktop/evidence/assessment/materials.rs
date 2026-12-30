use super::*;
use url::Url;

pub(super) fn source(item: &Value) -> Result<(), Error> {
    if let Some(value) = item["url"].as_str() {
        let url = Url::parse(value).map_err(|_| Error::Invalid)?;
        check(
            url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none_or(str::is_empty)
                && url.fragment().is_none_or(str::is_empty),
        )?;
    }
    Ok(())
}

pub(super) fn catalog(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
) -> Result<Value, Error> {
    let mut stmt = db.prepare(
        "SELECT id,label,url,rights,revision,category,created_at FROM reading_materials
        WHERE user_id=?1 AND language=?2 ORDER BY created_at DESC,revision DESC,id DESC",
    )?;
    let mut rows = stmt.query(params![user, lang.code()])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let item = json!({"id":row.get::<_,String>("id")?,"label":row.get::<_,String>("label")?,
            "url":row.get::<_,Option<String>>("url")?,"rights":row.get::<_,String>("rights")?,
            "revision":row.get::<_,u32>("revision")?,"category":row.get::<_,String>("category")?,
            "createdAt":row.get::<_,String>("created_at")?});
        source(&item)?;
        items.push(item);
    }
    let data = json!({"userId":user,"language":lang,"items":items});
    rules.validate("archiveCatalog", &data)?;
    Ok(data)
}

pub(super) fn detail(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
) -> Result<Value, Error> {
    let mut stmt=db.prepare("SELECT label,url,rights,category,body,revision,source_key,material_key FROM reading_materials
        WHERE user_id=?1 AND language=?2 AND id=?3")?;
    let mut rows = stmt.query(params![user, lang.code(), id])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let body = row.get::<_, String>("body")?;
    check(
        !body.trim_matches(js_space).is_empty()
            && !body.chars().any(forbidden)
            && body.len() <= rules.max_archive_bytes,
    )?;
    let material = json!({"label":row.get::<_,String>("label")?,"url":row.get::<_,Option<String>>("url")?,
        "rights":row.get::<_,String>("rights")?,"category":row.get::<_,String>("category")?,"text":body});
    source(&material)?;
    check(
        hash(("archive-v1", user, lang, &material))? == id
            && hash((&material["label"], &material["url"]))?
                == row.get::<_, String>("source_key")?
            && material_key(lang, &body)? == row.get::<_, String>("material_key")?,
    )?;
    let result = json!({"userId":user,"language":lang,"id":id,"revision":row.get::<_,u32>("revision")?,"material":material});
    rules.validate("archiveDetail", &result)?;
    Ok(result)
}

pub(super) fn save(
    rules: &Resources,
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    mut raw: Value,
    now: i64,
) -> Result<Value, Error> {
    use rusqlite::OptionalExtension;
    for (field, max) in [("label", 180), ("category", 50)] {
        let value = text(&raw[field])?.trim_matches(js_space);
        check(value.encode_utf16().count() <= max && !value.chars().any(char::is_control))?;
        raw[field] = json!(value);
    }
    let body = text(&raw["text"])?;
    check(
        body.len() <= rules.max_archive_bytes
            && !body.trim_matches(js_space).is_empty()
            && !body.chars().any(forbidden)
            && raw["url"].as_str().is_none_or(|s| {
                s.encode_utf16().count() <= 1000 && !s.chars().any(char::is_control)
            }),
    )?;
    rules.validate("archiveMaterial", &raw)?;
    source(&raw)?;
    let label = text(&raw["label"])?;
    let category = text(&raw["category"])?;
    let rights = text(&raw["rights"])?;
    let url = raw["url"].as_str();
    // Zod orders the metadata before the unmodified body, including its original whitespace.
    let material = json!({"label":label,"url":url,"rights":rights,"category":category,"text":body});
    let id = hash(("archive-v1", user, lang, &material))?;
    let prior: Option<(u32, String)> = db
        .query_row(
            "SELECT revision,created_at FROM reading_materials
        WHERE user_id=?1 AND language=?2 AND id=?3",
            params![user, lang.code(), id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (revision, created) = if let Some(saved) = prior {
        check(detail(rules, db, user, lang, &id)?["material"] == material)?;
        saved
    } else {
        let key = hash((label, url))?;
        let revision: u32 = db.query_row(
            "SELECT coalesce(max(revision),0)+1 FROM reading_materials
            WHERE user_id=?1 AND language=?2 AND source_key=?3",
            params![user, lang.code(), key],
            |r| r.get(0),
        )?;
        let created = timestamp(now)?;
        crate::desktop::changed(db.execute("INSERT INTO reading_materials
            (id,user_id,language,source_key,material_key,revision,label,url,rights,category,body,created_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![id,user,lang.code(),key,material_key(lang,body)?,revision,label,url,rights,category,body,created])?)?;
        (revision, created)
    };
    let heading = json!({"label":label,"url":url,"rights":rights,"category":category,"id":id,"revision":revision,"createdAt":created});
    rules.validate("archiveHeading", &heading)?;
    Ok(heading)
}

pub(super) fn preview(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    raw: Value,
) -> Result<Value, PrepareError> {
    rules.validate("readingMaterial", &raw)?;
    source(&raw)?;
    let mut keys = HashSet::new();
    let mut length = 0;
    let mut excerpt = |v: &Value| -> Result<String, PrepareError> {
        let segment = text(v)?.trim_matches(js_space);
        let size = segment.encode_utf16().count();
        length += size;
        check(size >= 10 && length <= rules.max_excerpt_chars && !segment.chars().any(forbidden))?;
        if !keys.insert(material_key(lang, segment)?) {
            return Err(PrepareError::DuplicateExcerpt);
        }
        Ok(segment.to_owned())
    };
    // Preserve the protocol's canonical property order for the generation receipt.
    let mut material = json!({"label":text(&raw["label"])?.trim_matches(js_space),"rights":raw["rights"],
        "url":raw["url"],"type":raw["type"],"text":excerpt(&raw["text"])?});
    if let Some(more) = raw.get("additional") {
        material["additional"] = json!(
            array(more)?
                .iter()
                .map(excerpt)
                .collect::<Result<Vec<_>, _>>()?
        );
    }
    ensure_new(rules, db, user, lang, &keys)?;
    let token = hash(("material-v1", user, lang, &material))?;
    let result = json!({"userId":user,"language":lang,"material":material,"token":token});
    rules.validate("materialPreview", &result)?;
    Ok(result)
}

pub(super) fn ensure_new(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    keys: &HashSet<String>,
) -> Result<(), PrepareError> {
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM assessment_versions
        WHERE user_id=?1 AND language=?2 AND state!='excluded' AND material_key IN (SELECT value FROM json_each(?3)))",
        params![user,lang.code(),json!(keys).to_string()],|r|r.get(0))?;
    if exists || (lang == Language::En && keys.iter().any(|key| rules.checks.contains_key(key))) {
        return Err(PrepareError::KnownMaterial);
    }
    Ok(())
}
