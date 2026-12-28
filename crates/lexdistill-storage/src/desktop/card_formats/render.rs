//! The two stages mirror packages/flashcards/src/render/card-templates.ts.
mod pitch;
use super::{Catalog, Fields, Format, FormatError, Result};
use crate::desktop::{collected_term::limited, vocabulary_card::trimmed};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path, sync::LazyLock};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    format_id: Option<String>,
    inline_format: Option<Format>,
    entry: Entry,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) headword: String,
    pub(super) meanings: Vec<String>,
    pub(super) reading: Option<String>,
    pub(super) pitch_label: Option<String>,
    pub(super) pitch_positions: Option<Vec<f64>>,
    pub(super) frequency: Option<f64>,
    pub(super) sentence: Option<String>,
    pub(super) source_url: Option<String>,
    pub(super) tags: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Preview {
    format: Format,
    rendered: Rendered,
    issues: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Rendered {
    pub(super) fields: Fields,
    front_html: String,
    back_html: String,
}

impl Catalog {
    pub(super) fn resolve_format(&self, db: &rusqlite::Connection, id: &str) -> Result<Format> {
        Ok({
            let stored = Format::load(db, id)?;
            match (stored, self.builtin(id)) {
                (Some(f), Some(b))
                    if !f.user_modified && f.template_version < b.template_version =>
                {
                    b.clone()
                }
                (Some(f), _) => f,
                (None, Some(b)) => b.clone(),
                _ => {
                    return Err(FormatError::Invalid(
                        "找不到该卡片模板，请先选择或恢复内置模板。".into(),
                    ));
                }
            }
        })
    }

    pub fn preview_card(&self, path: &Path, request: Request) -> Result<Preview> {
        if trimmed(&request.entry.headword).is_empty() {
            return Err(FormatError::Invalid("预览条目缺少词头。".into()));
        }
        let mut format = if let Some(mut draft) = request.inline_format {
            draft.template_version = 0;
            draft.user_modified = true;
            draft
        } else {
            let id = request.format_id.as_deref().unwrap_or("study-basic");
            let db = self.checked_reader(path)?;
            self.resolve_format(&db, id)?
        };
        format.normalize()?;
        Ok(Preview {
            issues: issues(&format)?,
            rendered: render(&format, &request.entry)?,
            format,
        })
    }
}

const MARKERS: [&str; 11] = [
    "expression",
    "reading",
    "glossary",
    "sentence",
    "audio",
    "tags",
    "url",
    "pitch-accent",
    "pitch-graph",
    "frequency",
    "furigana",
];
static MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{([A-Za-z][A-Za-z0-9-]*)\}").unwrap());
static FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{\s*([A-Za-z][A-Za-z0-9_:]*)\s*\}\}").unwrap());
static SECTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{\s*([#^/])\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}").unwrap());
static FILTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{\s*(type|furigana|kanji|kana|romaji)\s*:").unwrap());
static CLOZE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\{\{c[0-9]+::(.*?)\}\}").unwrap());
static HTML: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());

pub(super) fn issues(format: &Format) -> Result<Vec<String>> {
    let mut issues = Vec::new();
    for (name, value) in &format.fields {
        let mut seen = HashSet::new();
        for cap in MARKER.captures_iter(value) {
            let key = cap.get(1).unwrap().as_str();
            if !MARKERS.contains(&key) && seen.insert(key) {
                issues.push(format!(
                    "字段 {name}：未知字段标记 {{{key}}}（v1 支持：{})",
                    MARKERS.join(" / ")
                ));
                if issues.len() > 256 {
                    return Err(too_large());
                }
            }
        }
    }
    issues.extend(template_issues(
        &format.front_template,
        &format.back_template,
    ));
    let probe = Entry {
        headword: "検証".into(),
        reading: Some("けんしょう".into()),
        meanings: vec!["验证".into()],
        ..Default::default()
    };
    if trimmed(&render(format, &probe)?.front_html).is_empty() {
        issues.push("正面模板渲染为空：示例词条下正面没有任何内容".into());
    }
    Ok(issues)
}

pub(super) fn template_issues(front: &str, back: &str) -> Vec<String> {
    let mut issues = Vec::new();
    for (side, text) in [("正面", front), ("背面", back)] {
        let (mut opens, mut closes) = (0, 0);
        for cap in SECTION.captures_iter(text) {
            if &cap[1] == "/" {
                closes += 1;
            } else {
                opens += 1;
            }
        }
        if opens != closes {
            issues.push(format!("{side}模板：条件块未闭合（{{{{#}}}}/{{{{^}}}} 共 {opens} 个，{{{{/}}}} 共 {closes} 个）"));
        }
        if FILTER.is_match(text) {
            issues.push(format!("{side}模板：使用了尚不支持的 Anki 过滤器（如 {{{{type:}}}} 答案输入 / 日语注音系），将原样输出不渲染"));
        }
    }

    issues
}

fn escape(s: &str) -> String {
    pitch::xml(s).replace('\'', "&#39;")
}

impl Entry {
    fn context(&self) -> (Fields, String) {
        let word = escape(&limited(&self.headword, 128));
        let mut glossary = String::new();
        for raw in self.meanings.iter().take(24) {
            let m = limited(raw, 2000);
            if !trimmed(&m).is_empty() {
                glossary.push_str(&format!("<div>{}</div>", escape(&m)));
            }
        }
        if glossary.is_empty() {
            glossary = format!("<div>{word}</div>");
        }
        let get = |v: &Option<String>, max| limited(v.as_deref().unwrap_or_default(), max);
        let reading = get(&self.reading, 128);
        let label = get(&self.pitch_label, 256);
        let graph = self
            .pitch_positions
            .iter()
            .flatten()
            .find(|p| **p >= 0.0)
            .map_or_else(String::new, |p| pitch::svg(&reading, *p, &label));
        let tags = self
            .tags
            .iter()
            .flatten()
            .take(16)
            .map(|s| limited(s, 64))
            .collect::<Vec<_>>()
            .join(" ");
        let fields = Fields::from([
            ("expression".into(), word.clone()),
            ("furigana".into(), word),
            ("reading".into(), escape(&reading)),
            ("glossary".into(), glossary),
            ("sentence".into(), escape(&get(&self.sentence, 1000))),
            ("audio".into(), String::new()),
            ("tags".into(), escape(&tags)),
            ("url".into(), escape(&get(&self.source_url, 500))),
            ("pitch-accent".into(), label),
            ("pitch-graph".into(), graph),
            (
                "frequency".into(),
                self.frequency.map_or_else(String::new, |n| format!("#{n}")),
            ),
        ]);
        (fields, tags)
    }
}

// Repeated glossary and FrontSide references must not multiply into unbounded IPC data.
fn too_large() -> FormatError {
    FormatError::Invalid("模板渲染结果过大，请减少重复的字段引用。".into())
}
fn expand(
    pattern: &Regex,
    input: &str,
    budget: &mut usize,
    resolve: impl Fn(&Captures<'_>) -> String,
) -> Result<String> {
    let mut out = String::new();
    let mut start = 0;
    for cap in pattern.captures_iter(input) {
        let m = cap.get(0).unwrap();
        let value = resolve(&cap);
        *budget = budget
            .checked_sub(m.start() - start + value.len())
            .ok_or_else(too_large)?;
        out.push_str(&input[start..m.start()]);
        out.push_str(&value);
        start = m.end();
    }
    *budget = budget
        .checked_sub(input.len() - start)
        .ok_or_else(too_large)?;
    out.push_str(&input[start..]);
    Ok(out)
}

struct Note<'a> {
    fields: &'a Fields,
    front: Option<&'a str>,
    tags: &'a str,
}
impl Note<'_> {
    fn get(&self, name: &str) -> &str {
        match name {
            "FrontSide" => self.front.unwrap_or_default(),
            "Tags" => self.tags,
            "Deck" | "Subdeck" => "",
            _ => self.fields.get(name).map_or("", String::as_str),
        }
    }
    fn sections(&self, text: &str) -> String {
        let mut out = text.to_owned();
        for _ in 0..8 {
            let tokens: Vec<_> = SECTION.captures_iter(&out).collect();
            let mut next = String::new();
            let mut start = 0;
            for (i, open) in tokens.iter().enumerate() {
                let m = open.get(0).unwrap();
                if m.start() < start || &open[1] == "/" {
                    continue;
                }
                let Some(close) = tokens[i + 1..]
                    .iter()
                    .find(|c| &c[1] == "/" && c[2] == open[2])
                else {
                    continue;
                };
                let end = close.get(0).unwrap();
                next.push_str(&out[start..m.start()]);
                if trimmed(self.get(&open[2])).is_empty() == (&open[1] == "^") {
                    next.push_str(&out[m.end()..end.start()]);
                }
                start = end.end();
            }
            if start == 0 {
                break;
            }
            next.push_str(&out[start..]);
            out = next;
        }
        out
    }

    fn field(&self, raw: &str) -> String {
        let Some((filter, name)) = raw.split_once(':') else {
            return self.get(raw).into();
        };
        let value = self.fields.get(name).map_or("", String::as_str);
        match filter {
            "hint" if !trimmed(value).is_empty() => format!(
                "<details class=\"anki-hint\"><summary>{}</summary>{value}</details>",
                escape(name)
            ),
            "text" => escape(&HTML.replace_all(value, "")),
            "cloze" => CLOZE
                .replace_all(value, |c: &Captures<'_>| {
                    let mut parts = c[1].split("::");
                    let body = parts.next().unwrap_or_default();
                    if self.front.is_some() {
                        body.to_owned()
                    } else {
                        parts
                            .next()
                            .filter(|s| !s.is_empty())
                            .unwrap_or("[...]")
                            .to_owned()
                    }
                })
                .into_owned(),
            _ => String::new(),
        }
    }
}

pub(super) fn render(format: &Format, entry: &Entry) -> Result<Rendered> {
    render_with_audio(format, entry, "")
}

pub(super) fn render_with_audio(format: &Format, entry: &Entry, audio: &str) -> Result<Rendered> {
    let (mut ctx, tags) = entry.context();
    ctx.insert("audio".into(), audio.into());
    let mut budget = 4 * 1024 * 1024;
    let mut fields = Fields::new();
    for (name, template) in &format.fields {
        let text = expand(&MARKER, template, &mut budget, |c| {
            ctx.get(&c[1]).cloned().unwrap_or_else(|| c[0].into())
        })?;
        fields.insert(name.clone(), text);
    }
    let front = Note {
        fields: &fields,
        tags: &tags,
        front: None,
    };
    let front_html = expand(
        &FIELD,
        &front.sections(&format.front_template),
        &mut budget,
        |c| front.field(&c[1]),
    )?;
    let back = Note {
        front: Some(&front_html),
        ..front
    };
    let back_html = expand(
        &FIELD,
        &back.sections(&format.back_template),
        &mut budget,
        |c| back.field(&c[1]),
    )?;
    Ok(Rendered {
        fields,
        front_html,
        back_html,
    })
}
