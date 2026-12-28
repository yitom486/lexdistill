use super::*;
use rusqlite::OptionalExtension;

pub(super) fn signature(q: &Value, lang: Language) -> Result<Vec<String>, Error> {
    if q["type"] == "choice" {
        let answer = text(&q["answer"])?;
        let index = answer
            .as_bytes()
            .first()
            .and_then(|v| v.checked_sub(b'A'))
            .ok_or(Error::Invalid)?;
        return Ok(vec![item::answer_text(
            text(&q["options"][index as usize])?,
            false,
        )]);
    }
    let mut values = array(&q["answers"])?
        .iter()
        .map(|v| Ok(item::answer_text(text(v)?, lang == Language::En)))
        .collect::<Result<Vec<_>, Error>>()?;
    values.sort();
    Ok(values)
}

struct Bank<'a> {
    db: &'a Connection,
    rules: &'a Resources,
    user: &'a str,
    lang: Language,
    source: &'a str,
}

// Do not include the source being revised or superseded revisions in the conflict check.
impl Bank<'_> {
    fn conflict(&self, key: &str, current: Option<&str>, q: &Value) -> Result<bool, Error> {
        let mut stmt=self.db.prepare_cached("SELECT o.id AS origin_id,o.version_id,o.source_key,o.external_id,o.revision,o.provenance_json,
            v.material_key,v.item_key,v.skill_id,v.content_json,v.state FROM assessment_versions v
            JOIN assessment_origins o ON v.id=o.version_id AND o.user_id=v.user_id AND o.language=v.language
            WHERE v.user_id=?1 AND v.language=?2 AND v.item_key=?3 AND v.state='approved' AND o.id IS NOT ?4
            AND NOT EXISTS(SELECT 1 FROM assessment_origins newer WHERE newer.user_id=o.user_id AND newer.language=o.language
                AND newer.source_key=o.source_key AND newer.external_id=o.external_id AND newer.revision>o.revision)")?;
        let mut rows = stmt.query(params![self.user, self.lang.code(), key, current])?;
        let incoming = signature(q, self.lang)?;
        while let Some(row) = rows.next()? {
            let stored = Item::load(self.rules, row, self.user, self.lang)?;
            if signature(&stored.content, self.lang)? != incoming {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn decision(
        &self,
        external: &str,
        q: &Value,
        keys: &item::Keys,
        versions: &mut Vec<Option<String>>,
    ) -> Result<(&'static str, &'static str), Error> {
        let args = params![self.user, self.lang.code(), self.source, external];
        let current=self.db.prepare_cached("SELECT id,version_id FROM assessment_origins
            WHERE user_id=?1 AND language=?2 AND source_key=?3 AND external_id=?4 ORDER BY revision DESC LIMIT 1")?
            .query_row(args,|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
        // The gateway binds these origins even for blocked versions or conflicting answers.
        versions.push(current.as_ref().map(|(id, _)| id.clone()));
        let state: Option<String> = self
            .db
            .prepare_cached(
                "SELECT state FROM assessment_versions WHERE user_id=?1 AND language=?2 AND id=?3",
            )?
            .query_row(params![self.user, self.lang.code(), keys.version], |r| {
                r.get(0)
            })
            .optional()?;
        if state.as_deref().is_some_and(|v| v != "approved") {
            return Ok(("invalid", "已有版本尚未审核或已被停用"));
        }
        if let Some((_, version)) = &current {
            if version == &keys.version {
                return Ok(("duplicate", "已在题库中"));
            }
            let historical:bool=self.db.prepare_cached("SELECT EXISTS(SELECT 1 FROM assessment_origins WHERE user_id=?1 AND language=?2
                AND source_key=?3 AND external_id=?4 AND version_id=?5)")?
                .query_row(params![self.user,self.lang.code(),self.source,external,keys.version],|r|r.get(0))?;
            if historical {
                return Ok(("historical", "旧版本，不覆盖现行题目"));
            }
        }
        if self.conflict(&keys.item, current.as_ref().map(|(id, _)| id.as_str()), q)? {
            return Ok(("invalid", "同题与其他现行来源的答案冲突，请先核对原题"));
        }
        Ok(if current.is_some() {
            ("revision", "保留历史并新增修订")
        } else if state.is_some() {
            ("link", "已有相同内容，追加来源")
        } else {
            ("add", "新题")
        })
    }
}

pub(super) struct Plan {
    pub(super) preview: Value,
    changes: Vec<(String, item::Keys)>,
    provenance: Value,
}

pub(super) fn plan(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    file: question_file::File,
) -> Result<Plan, Error> {
    let bank = Bank {
        db,
        rules,
        user,
        lang,
        source: &file.source_key,
    };
    let mut ids = HashSet::new();
    let mut stems = HashSet::new();
    let mut versions = Vec::new();
    let mut lines = Vec::new();
    let mut changes = Vec::new();
    let mut invalid = 0;
    for (i, raw) in file.rows.into_iter().enumerate() {
        let row = i + 1;
        let mut reject = |message: &str| {
            invalid += 1;
            lines.push(json!({"row":row,"status":"invalid","message":message,"externalId":null,"skillId":null,"type":null}));
        };
        let (external, q) = match question_file::item(rules, lang, raw) {
            Ok(v) => v,
            Err(message) => {
                reject(message);
                continue;
            }
        };
        if !ids.insert(external.clone()) {
            reject("文件内题目 ID 重复");
            continue;
        }
        let keys = item::Keys::new(&q, user, lang)?;
        if !stems.insert(keys.item.clone()) {
            reject("同一文件包含重复题面");
            continue;
        }
        let (status, message) = bank.decision(&external, &q, &keys, &mut versions)?;
        if status == "invalid" {
            reject(message);
            continue;
        }
        if matches!(status, "revision" | "add" | "link") {
            changes.push((external.clone(), keys));
        }
        lines.push(json!({"row":row,"externalId":external,"skillId":q["skillId"],"type":q["type"],"status":status,"message":message}));
    }
    let token = hash((
        user,
        lang,
        &file.source_key,
        &file.provenance,
        versions,
        &lines,
    ))?;
    let data = json!({"token":token,"digest":file.provenance["digest"],"lines":lines,"changes":changes.len(),"invalid":invalid});
    rules.validate("questionPreview", &data)?;
    Ok(Plan {
        preview: data,
        changes,
        provenance: file.provenance,
    })
}

// Called only under BEGIN IMMEDIATE. A retry after a lost receipt may now be all skips.
pub(super) fn commit(
    rules: &Resources,
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    file: question_file::File,
    token: &str,
    now: i64,
) -> Result<Value, Error> {
    let Plan {
        preview,
        changes,
        provenance,
    } = plan(rules, db, user, lang, file)?;
    check(preview["invalid"] == 0)?;
    if !changes.is_empty() && preview["token"] != token {
        return Err(Error::Stale);
    }
    let created = changes.len();
    let skipped = array(&preview["lines"])?.len() - created;
    item::register(rules, db, user, lang, &provenance, changes, now)?;
    let result = json!({"digest":preview["digest"],"created":created,"skipped":skipped});
    rules.validate("importReceipt", &result)?;
    Ok(result)
}
