use super::{Catalog, Error, Result, archive::Package};
use crate::desktop::card_formats::render;
use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, path::Path, sync::LazyLock};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub digest: String,
    file_label: String,
    note_count: usize,
    card_count: usize,
    decks: Vec<Deck>,
    models: Vec<Model>,
    media_file_count: usize,
    media_ref_count: usize,
    truncated: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Deck {
    name: String,
    note_count: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    model_name: String,
    anki_fields: Vec<String>,
    front: String,
    back: String,
    css: String,
    field_mapping: IndexMap<String, Option<String>>,
    compat_issues: Vec<String>,
    example_note_count: usize,
}

fn compat(front: &str, back: &str, css: &str) -> Vec<String> {
    static SCRIPT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<script[\s>]").unwrap());
    static STYLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<style[\s>]").unwrap());
    static SPECIAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\{\{\s*[#^/]?\s*(Card|Type)(?::[A-Za-z0-9_:]*)?\s*\}\}").unwrap()
    });
    let mut issues = render::template_issues(front, back);
    let html = format!("{front}\n{back}");
    if SCRIPT.is_match(&html) {
        issues.push("模板含 <script> 脚本：为安全起见永不执行，相关交互在 Anki 中将失效".into());
    }
    let mut used = Vec::new();
    for m in SPECIAL.captures_iter(&html) {
        let name = format!("{{{{{}}}}}", &m[1]);
        if !used.contains(&name) {
            used.push(name);
        }
    }
    if !used.is_empty() {
        issues.push(format!(
            "使用了 v1 不渲染的特殊占位（{}），将显示为空",
            used.join("、")
        ));
    }
    if STYLE.is_match(&html) {
        issues.push("模板内嵌 <style>：建议移到样式（CSS）栏，保持与 Anki 结构一致".into());
    }
    if css.trim().is_empty() {
        issues.push("样式（CSS）为空：卡片将使用 Anki 默认外观".into());
    }
    issues
}

pub(super) struct Index {
    pub counts: IndexMap<String, usize>,
    decks: HashMap<i64, String>,
    cards: HashMap<i64, i64>,
    card_count: usize,
    models: IndexMap<String, Value>,
}
impl Index {
    pub fn load(package: &Package) -> Result<Self> {
        let db = &package.db;
        let (models, decks): (String, String) =
            db.query_row("SELECT models,decks FROM col LIMIT 1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        let models: IndexMap<String, Value> = serde_json::from_str(&models)?;
        let raw: HashMap<String, Value> = serde_json::from_str(&decks)?;
        if models.len() > 512 || raw.len() > 20000 {
            return Err(Error::Invalid);
        }
        let mut decks = HashMap::new();
        for (key, deck) in raw {
            if let (Ok(id), Some(name)) = (key.parse::<i64>(), deck["name"].as_str()) {
                if name.len() > 1024 || name.is_empty() {
                    return Err(Error::Invalid);
                }
                decks.insert(id, name.to_string());
            }
        }
        let mut cards = HashMap::new();
        let mut card_count = 0;
        let mut stmt = db.prepare("SELECT nid,did FROM cards")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            package.control.check()?;
            card_count += 1;
            if card_count > 1_000_000 {
                return Err(Error::Invalid);
            }
            cards.entry(row.get(0)?).or_insert(row.get(1)?);
        }
        Ok(Self {
            decks,
            cards,
            card_count,
            models,
            counts: IndexMap::new(),
        })
    }
    pub fn deck(&self, nid: i64) -> &str {
        self.cards
            .get(&nid)
            .and_then(|d| self.decks.get(d))
            .map_or("Default", String::as_str)
    }
}
pub(super) static SOUND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[sound:([^\]]+)\]").unwrap());
static IMG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<img[^>]+src=").unwrap());

impl Catalog {
    pub fn analyze_apkg(&self, path: &Path) -> Result<Analysis> {
        let package = Package::open(path, None, Default::default())?;
        let mut index = Index::load(&package)?;
        let mut model_counts = HashMap::<i64, usize>::new();
        let mut note_count = 0;
        let mut media_ref_count = 0;
        let mut q = package.db.prepare("SELECT id,mid,flds FROM notes")?;
        let mut rows = q.query([])?;
        while let Some(row) = rows.next()? {
            package.control.check()?;
            note_count += 1;
            if note_count > 500_000 {
                return Err(Error::Invalid);
            }
            let deck = index.deck(row.get(0)?).to_owned();
            *index.counts.entry(deck).or_default() += 1;
            *model_counts.entry(row.get(1)?).or_default() += 1;
            let fields: String = row.get(2)?;
            media_ref_count += SOUND.find_iter(&fields).count() + IMG.find_iter(&fields).count();
        }
        let mut models = Vec::new();
        for (id, m) in index.models {
            let name = m["name"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Model {id}"));
            if !m.is_object()
                || name == "__proto__"
                || name.is_empty()
                || models.iter().any(|v: &Model| v.model_name == name)
            {
                return Err(Error::Invalid);
            }
            let fields: Vec<_> = m["flds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|f| f["name"].as_str().map(str::to_owned))
                .collect();
            if fields.len() > 256 || fields.iter().any(|s| s == "__proto__" || s.is_empty()) {
                return Err(Error::Invalid);
            }
            let mapping: IndexMap<_, _> = fields
                .iter()
                .map(|f| {
                    let key: String = f
                        .to_lowercase()
                        .chars()
                        .filter(|c| !c.is_whitespace() && !matches!(c, '_' | '-'))
                        .collect();
                    (f.clone(), self.apkg_markers.get(&key).cloned())
                })
                .collect();
            if mapping.len() != fields.len() {
                return Err(Error::Invalid);
            }
            let first = &m["tmpls"][0];
            let front = first["qfmt"].as_str().unwrap_or_default();
            let back = first["afmt"].as_str().unwrap_or_default();
            let css = m["css"].as_str().unwrap_or_default();
            models.push(Model {
                model_name: name,
                anki_fields: fields,
                field_mapping: mapping,
                compat_issues: compat(front, back, css),
                front: front.into(),
                back: back.into(),
                css: css.into(),
                example_note_count: id
                    .parse::<i64>()
                    .ok()
                    .and_then(|mid| model_counts.get(&mid).copied())
                    .unwrap_or(0),
            });
        }
        let mut decks: Vec<_> = index
            .counts
            .into_iter()
            .map(|(name, note_count)| Deck { name, note_count })
            .collect();
        decks.sort_by_key(|v| std::cmp::Reverse(v.note_count));
        models.sort_by_key(|v| std::cmp::Reverse(v.example_note_count));
        Ok(Analysis {
            digest: package.digest,
            file_label: package.label,
            note_count,
            card_count: index.card_count,
            decks,
            models,
            media_file_count: package.media_count,
            media_ref_count,
            truncated: false,
        })
    }
}
