//! Read from the same document scope for listing, scoring and delayed review.
use super::*;
use crate::desktop::{activity, changed, skills, timestamp};
use rusqlite::{OptionalExtension, Row};
mod answers;
mod save;
mod template;
pub use template::ReadingTemplate;

fn today(ms: i64) -> Result<NaiveDate, Error> {
    Ok(DateTime::from_timestamp_millis(ms)
        .ok_or(Error::Invalid)?
        .date_naive())
}

impl Catalog {
    pub fn news_topics(&self) -> &Value {
        &self.evidence.topics
    }
    pub fn generation_presets(&self) -> &Value {
        &self.evidence.presets
    }

    pub(in crate::desktop) fn seed_readings(
        &self,
        db: &Connection,
        now: &str,
    ) -> Result<(), Error> {
        let mut insert = db.prepare(
            "INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,
             topic,difficulty,source_url,source_publisher,created_at,updated_at)
             VALUES(?1,'default_user',?2,?3,lower(?4),?5,?6,?7,?8,?9,?10,?11,?11)",
        )?;
        for set in array(&self.assembly["readings"])? {
            self.evidence.validate("passage", set)?;
            let kind = if set["origin"] == "news" {
                "news"
            } else {
                "ai_generated"
            };
            let ast = json!({"questions":set["questions"]});
            changed(insert.execute(params![
                text(&set["id"])?,
                text(&set["title"])?,
                kind,
                text(&set["language"])?,
                text(&set["body"])?,
                ast.to_string(),
                text(&set["topic"])?,
                set["difficulty"].as_i64().ok_or(Error::Invalid)?,
                set["sourceUrl"].as_str(),
                text(&set["sourceLabel"])?,
                now
            ])?)?;
        }
        Ok(())
    }

    pub fn reading_sets(
        &self,
        path: &Path,
        user: &str,
        lang: Option<Language>,
        origin: Option<&str>,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        if !matches!(origin, None | Some("ai" | "news" | "user_import")) {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let day = today(ms)?.to_string();
        let mut sets = self.passages(&tx, user, lang, origin, None)?;
        for set in &mut sets {
            let id = text(&set["id"])?.to_owned();
            if let Some((receipt, _)) = self.evidence.attempt(&tx, user, &id, None, false)? {
                set["lastAttempt"] = receipt;
            }
            // The newest round may have no transfer task. Preserve the last one that does.
            if let Some((_, Some(mut review))) =
                self.evidence.attempt(&tx, user, &id, None, true)?
            {
                review["due"] =
                    json!(review.get("result").is_none() && text(&review["day"])? < day.as_str());
                set["review"] = review;
            }
        }
        Ok(Value::Array(sets))
    }

    pub(in crate::desktop) fn passages(
        &self,
        db: &Connection,
        user: &str,
        lang: Option<Language>,
        origin: Option<&str>,
        id: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        let mut st=db.prepare(
            "SELECT id,user_id,source_kind,upper(language) AS lang,title,topic,difficulty,content,
             ast_json,source_kind_detail,source_publisher,news_publisher,fetch_status,source_url,created_at
             FROM documents WHERE source_kind IN ('ai_generated','news','user_import')
             AND user_id IN (?1,'system','default_user') AND (?2 IS NULL OR lower(language)=?2)
             AND (?3 IS NULL OR id=?3) ORDER BY created_at DESC")?;
        let mut rows = st.query(params![user, lang.map(Language::code), id])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let key: String = row.get("id")?;
            let sample = if row.get::<_, String>("user_id")? == "default_user" {
                let Some(seed) = array(&self.assembly["readings"])?
                    .iter()
                    .find(|s| s["id"] == key)
                else {
                    continue;
                };
                Some(text(&seed["sourceLabel"])?)
            } else {
                None
            };
            let kind: String = row.get("source_kind")?;
            let source = match kind.as_str() {
                "ai_generated" => "ai",
                _ if sample.is_some() => "ai",
                "news" => "news",
                _ => "user_import",
            };
            if origin.is_some_and(|o| o != source) {
                continue;
            }
            let set = passage(row, &key, source, sample)?;
            self.evidence.validate("passage", &set)?;
            out.push(set);
        }
        Ok(out)
    }
}

fn passage(row: &Row<'_>, id: &str, source: &str, sample: Option<&str>) -> Result<Value, Error> {
    let optional = |key: &str| row.get::<_, Option<String>>(key);
    let detail = optional("source_kind_detail")?;
    let publisher = optional("news_publisher")?;
    let summary = detail.as_deref() == Some("full_text");
    let label = if let Some(s) = sample {
        s.to_owned()
    } else if source == "ai" {
        optional("source_publisher")?
            .filter(|s| detail.as_deref() == Some("local_template") && !s.is_empty())
            .unwrap_or_else(|| "本地练习".into())
    } else if summary {
        format!("{} · RSS 摘要", publisher.as_deref().unwrap_or("新闻"))
    } else {
        optional("source_publisher")?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "来源未标注".into())
    };
    let kind = if source == "ai" {
        Some("local_template")
    } else if summary {
        Some("rss_summary")
    } else {
        detail
            .as_deref()
            .or((source == "user_import").then_some("user_import"))
    };
    let questions = match optional("ast_json")? {
        Some(raw) if !raw.is_empty() => {
            let mut ast: Value = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
            ast.get_mut("questions")
                .map(Value::take)
                .unwrap_or_else(|| json!([]))
        }
        _ => json!([]),
    };
    let mut value = json!({
        "id":id,"language":row.get::<_,String>("lang")?,"origin":source,"sourceLabel":label,
        "title":row.get::<_,String>("title")?,"body":row.get::<_,String>("content")?,
        "topic":optional("topic")?.filter(|s|!s.is_empty()).unwrap_or_else(||"综合".into()),
        "difficulty":row.get::<_,Option<i64>>("difficulty")?.unwrap_or(2),
        "questions":questions,"createdAt":row.get::<_,String>("created_at")?
    });
    if let Some(k) = kind {
        value["sourceKind"] = json!(k);
    }
    if sample.is_none()
        && let Some(url) = optional("source_url")?
    {
        value["sourceUrl"] = json!(url);
    }
    for (key, v) in [
        ("publisher", publisher),
        ("fetchStatus", optional("fetch_status")?),
    ] {
        if let Some(s) = v.filter(|s| !s.is_empty()) {
            value[key] = json!(s);
        }
    }
    Ok(value)
}

impl Resources {
    fn attempt(
        &self,
        db: &Connection,
        user: &str,
        id: &str,
        round: Option<u32>,
        review_only: bool,
    ) -> Result<Option<(Value, Option<Value>)>, Error> {
        let row = db
            .query_row(
                "SELECT round,receipt_json,review_json FROM reading_attempts
             WHERE user_id=?1 AND set_id=?2 AND (?3 IS NULL OR round=?3)
             AND (?4=0 OR review_json IS NOT NULL) ORDER BY round DESC LIMIT 1",
                params![user, id, round, review_only],
                |r| {
                    Ok((
                        r.get::<_, u32>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((n, raw, review)) = row else {
            return Ok(None);
        };
        let receipt = self.parse("reading", raw)?;
        let answers = array(&receipt["answers"])?;
        check(
            receipt["setId"] == id
                && receipt["round"] == n
                && number(&receipt["score"])? <= answers.len() as u64,
        )?;
        let review = review.map(|r| self.parse("review", r)).transpose()?;
        if let Some(v) = &review {
            let index = number(&v["index"])? as usize;
            check(
                v["setId"] == id
                    && v["round"] == n
                    && v["day"] == receipt["day"]
                    && answers.get(index) == Some(&v["selected"]),
            )?;
            if let Some(result) = v.get("result") {
                check(
                    text(&result["day"])? > text(&receipt["day"])?
                        && result["correct"]
                            == (result["answer"] == v["question"]["correctAnswer"]),
                )?;
            }
        }
        Ok(Some((receipt, review)))
    }
}
