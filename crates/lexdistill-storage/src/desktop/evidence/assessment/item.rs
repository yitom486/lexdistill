use super::*;
use rusqlite::Row;

pub(super) struct Item {
    pub(super) origin: String,
    pub(super) version: String,
    pub(super) key: String,
    pub(super) material: String,
    pub(super) content: Value,
    pub(super) kind: String,
    pub(super) source: Value,
    pub(super) external: String,
    pub(super) revision: u64,
    pub(super) state: String,
}
pub(super) fn choice(key: &str, count: usize) -> Result<(), Error> {
    check(key.len() == 1 && (b'A'..b'A' + count as u8).contains(&key.as_bytes()[0]))
}
pub(super) fn answer_text(value: &str, lower: bool) -> String {
    use unicode_normalization::UnicodeNormalization;
    let s = value
        .nfkc()
        .collect::<String>()
        .split(js_space)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if lower { s.to_lowercase() } else { s }
}

// Cross-field rules omitted by JSON Schema apply equally to stored and incoming questions.
pub(super) fn validate(q: &Value, lang: Language) -> Result<(), &'static str> {
    if q["type"] == "choice" {
        let options = q["options"].as_array().ok_or("选择题缺少选项")?;
        let answer = q["answer"].as_str().ok_or("缺少正确答案或答案格式错误")?;
        choice(answer, options.len()).map_err(|_| "正确选项不在选项列表中")?;
        let mut seen = HashSet::new();
        for value in options {
            if !seen.insert(answer_text(value.as_str().ok_or("选择题缺少选项")?, false)) {
                return Err("选项内容重复");
            }
        }
    }
    let skill = q["skillId"]
        .as_str()
        .ok_or("题目字段无效，请检查 skillId")?;
    if skill.contains(".reading.") && q["passage"].is_null() {
        return Err("阅读题缺少原文");
    }
    if !skill.starts_with(&format!("{}.", prefix(lang))) {
        return Err("考点与语种不符");
    }
    Ok(())
}

pub(super) struct Keys {
    pub version: String,
    pub material: String,
    pub item: String,
    pub(super) content: Value,
}
impl Keys {
    pub(super) fn new(q: &Value, user: &str, lang: Language) -> Result<Self, Error> {
        let skill = text(&q["skillId"])?;
        let stem = text(&q["prompt"])?;
        let passage = q["passage"].as_str();
        // Recreate Zod's canonical property order even if the stored JSON was re-encoded.
        let mut content = json!({"skillId":skill,"passage":q["passage"],"prompt":q["prompt"],"level":q["level"],"type":q["type"]});
        if q["type"] == "choice" {
            content["options"] = q["options"].clone();
            content["answer"] = q["answer"].clone();
        } else {
            content["answers"] = q["answers"].clone();
        }
        content["explanation"] = q["explanation"].clone();

        let version = hash(("assessment-v1", user, lang, &content))?;
        let material = material_key(lang, passage.unwrap_or(stem))?;
        let item = hash((lang, &material, assessment_text(stem)))?;
        Ok(Self {
            version,
            material,
            item,
            content,
        })
    }
}
fn source_key(source: &Value, external: &str) -> Result<String, Error> {
    Ok(match text(&source["kind"])? {
        "file" => format!("file:{}", hash((&source["label"], &source["url"]))?),
        "bundled" => format!("bundled:{}", text(&source["parser"])?),
        "ai" => format!(
            "ai:{}",
            external
                .rsplit_once('-')
                .filter(|(_, n)| !n.is_empty() && n.bytes().all(|d| d.is_ascii_digit()))
                .map_or(external, |(s, _)| s)
        ),
        _ => return Err(Error::Invalid),
    })
}

// Never attach an AI draft to an already approved or previously excluded version.
pub(super) fn register(
    rules: &Resources,
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    provenance: &Value,
    changes: Vec<(String, Keys)>,
    now: i64,
) -> Result<Vec<Value>, Error> {
    use crate::desktop::changed;
    let mut origins = Vec::with_capacity(changes.len());
    let at = timestamp(now)?;
    rules.validate("provenance", provenance)?;
    let source_json = provenance.to_string();
    let pending = provenance["kind"] == "ai";
    let mut insert = db.prepare(
        "INSERT INTO assessment_versions
        (id,user_id,language,item_key,material_key,skill_id,content_json,state,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?9,?8) ON CONFLICT(id) DO NOTHING",
    )?;
    let mut existing=db.prepare("SELECT content_json FROM assessment_versions
        WHERE id=?1 AND user_id=?2 AND language=?3 AND item_key=?4 AND material_key=?5 AND skill_id=?6 AND state='approved'")?;
    let mut next = db.prepare(
        "SELECT coalesce(max(revision),0)+1 FROM assessment_origins
        WHERE user_id=?1 AND language=?2 AND source_key=?3 AND external_id=?4",
    )?;
    let mut origin = db.prepare(
        "INSERT INTO assessment_origins
        (id,user_id,language,source_key,external_id,revision,version_id,provenance_json,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
    )?;
    for (external, keys) in changes {
        let source_key = source_key(provenance, &external)?;
        let skill = text(&keys.content["skillId"])?;
        let code = lang.code();
        if insert.execute(params![
            keys.version,
            user,
            code,
            keys.item,
            keys.material,
            skill,
            keys.content.to_string(),
            at,
            if pending { "pending" } else { "approved" }
        ])? == 0
        {
            check(!pending)?;
            let raw = existing.query_row(
                params![keys.version, user, code, keys.item, keys.material, skill],
                |r| r.get(0),
            )?;
            check(rules.parse("content", raw)? == keys.content)?;
        }
        let revision: u32 =
            next.query_row(params![user, code, source_key, external], |r| r.get(0))?;
        let id = hash((user, lang, &source_key, &external, revision, &keys.version))?;
        changed(origin.execute(params![
            id,
            user,
            code,
            source_key,
            external,
            revision,
            keys.version,
            source_json,
            at
        ])?)?;
        origins.push(json!(id));
    }
    Ok(origins)
}

impl Item {
    pub(super) fn grade(&self, answer: &str, lang: Language) -> Result<bool, Error> {
        check(!answer.trim_matches(js_space).is_empty())?;
        let q = &self.content;
        if q["type"] == "choice" {
            choice(answer, array(&q["options"])?.len())?;
            Ok(answer == q["answer"])
        } else {
            let norm = |s: &str| answer_text(s, lang == Language::En);
            let actual = norm(answer);
            Ok(array(&q["answers"])?
                .iter()
                .any(|v| v.as_str().is_some_and(|s| norm(s) == actual)))
        }
    }
    pub(super) fn load(
        rules: &Resources,
        row: &Row<'_>,
        user: &str,
        lang: Language,
    ) -> Result<Self, Error> {
        let origin: String = row.get("origin_id")?;
        let version: String = row.get("version_id")?;
        let material: String = row.get("material_key")?;
        let key: String = row.get("item_key")?;
        let q = rules.parse("content", row.get("content_json")?)?;
        let source = rules.parse("provenance", row.get("provenance_json")?)?;
        validate(&q, lang).map_err(|_| Error::Invalid)?;
        let keys = Keys::new(&q, user, lang)?;
        check(
            q["skillId"] == row.get::<_, String>("skill_id")?
                && keys.version == version
                && keys.material == material
                && keys.item == key,
        )?;
        let external: String = row.get("external_id")?;
        let kind = text(&source["kind"])?;
        let source_key = source_key(&source, &external)?;
        let revision = u64::from(row.get::<_, u32>("revision")?);
        check(
            source_key == row.get::<_, String>("source_key")?
                && origin == hash((user, lang, source_key, &external, revision, &version))?,
        )?;
        let state: String = row.get("state")?;
        check(matches!(
            state.as_str(),
            "approved" | "excluded" | "pending"
        ))?;
        if kind == "bundled" && source["parser"] == "reading-v1" {
            check(q["options"] == json!(["True", "False", "Not Given"]))?;
        }
        Ok(Self {
            origin,
            version,
            key,
            material,
            content: keys.content,
            kind: kind.into(),
            source,
            external,
            revision,
            state,
        })
    }
}
