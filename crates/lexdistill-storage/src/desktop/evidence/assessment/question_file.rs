//! Decode file inputs before the first SQLite lookup. No file paths or URLs are opened.
use super::*;
use csv::{ReaderBuilder, StringRecord};
use regex::Regex;
use std::sync::LazyLock;

const REQUIRED: [&str; 7] = [
    "id",
    "language",
    "type",
    "skillId",
    "prompt",
    "answer",
    "explanation",
];
const LETTERS: [&str; 8] = ["A", "B", "C", "D", "E", "F", "G", "H"];
const BAD_ROW: &str = "缺少有效的题目 ID、语种或 CSV 列数不正确";
const BAD_ANSWER: &str = "缺少正确答案或答案格式错误";
const BAD_OPTIONS: &str = "选择题需提供 2 至 8 个连续且互不重复的选项";

pub(super) struct File {
    pub source_key: String,
    pub provenance: Value,
    pub rows: Vec<Value>,
}

pub(super) fn decode(rules: &Resources, mut file: Value) -> Result<File, PrepareError> {
    let label = text(&file["label"])?.trim_matches(js_space).to_owned();
    file["label"] = json!(label);
    let raw = text(&file["text"])?;
    check(
        raw.len() <= rules.max_archive_bytes
            && label.encode_utf16().count() <= 180
            && file["url"]
                .as_str()
                .is_none_or(|s| s.encode_utf16().count() <= 1000),
    )?;
    rules.validate("questionFile", &file)?;
    materials::source(&file)?;
    let format = text(&file["format"])?;
    let body = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let max = rules.max_question_rows;
    let rows = if format == "csv" {
        csv_rows(body, max)?
    } else {
        match serde_json::from_str(body).map_err(|_| PrepareError::QuestionFormat)? {
            Value::Array(rows) => rows,
            _ => return Err(PrepareError::QuestionCount),
        }
    };
    if rows.is_empty() || rows.len() > max {
        return Err(PrepareError::QuestionCount);
    }
    let digest = format!("{:x}", Sha256::digest(raw.as_bytes()));
    let source_key = format!("file:{}", hash((&label, &file["url"]))?);
    let provenance = json!({"kind":"file","label":label,"url":file["url"],"rights":file["rights"],
        "parser":format!("{format}-v1"),"digest":digest});
    Ok(File {
        source_key,
        provenance,
        rows,
    })
}

// csv intentionally accepts stray quotes. The import contract rejects them and trims
// whitespace outside quotes only. Leave unescaping and record decoding to csv.
fn strict_csv(body: &str) -> Result<String, PrepareError> {
    static FIELD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\A[ \t\x0c]*("[^"]*(?:""[^"]*)*"|[^",\r\n]*?)[ \t\x0c]*(,|\r\n?|\n|\z)"#)
            .expect("static CSV field grammar")
    });
    let mut out = String::with_capacity(body.len());
    let mut tail = body;
    while !tail.is_empty() {
        let captures = FIELD.captures(tail).ok_or(PrepareError::QuestionFormat)?;
        out.push_str(&captures[1]);
        out.push_str(&captures[2]);
        tail = &tail[captures[0].len()..];
    }
    Ok(out)
}

fn csv_rows(body: &str, max: usize) -> Result<Vec<Value>, PrepareError> {
    let input = strict_csv(body)?;
    let mut reader = ReaderBuilder::new()
        .flexible(true)
        .from_reader(input.as_bytes());
    let cols = reader
        .headers()
        .map_err(|_| PrepareError::QuestionFormat)?
        .clone();
    let names: HashSet<_> = cols.iter().collect();
    if names.len() != cols.len()
        || REQUIRED.iter().any(|k| !names.contains(k))
        || names.iter().any(|k| {
            !REQUIRED.contains(k) && !LETTERS.contains(k) && !matches!(*k, "passage" | "level")
        })
    {
        return Err(PrepareError::QuestionHeader);
    }
    let mut rows = Vec::new();
    for record in reader.records().take(max + 1) {
        let cells = record.map_err(|_| PrepareError::QuestionFormat)?;
        let mut prior = 0;
        for cell in &cells {
            // csv-parse checks before appending each byte, after counting completed fields in UTF-16.
            if prior + cell.len() > 20_001 {
                return Err(PrepareError::QuestionFormat);
            }
            prior += cell.encode_utf16().count();
        }
        rows.push(csv_item(&cols, &cells));
    }
    Ok(rows)
}

fn csv_item(columns: &StringRecord, cells: &StringRecord) -> Value {
    if columns.len() != cells.len() {
        return Value::Null;
    }
    let fields: HashMap<_, _> = columns.iter().zip(cells).collect();
    let mut row = json!({});
    for name in REQUIRED {
        if name != "answer" {
            row[name] = json!(fields[name]);
        }
    }
    for name in ["passage", "level"] {
        row[name] = json!(fields.get(name).filter(|s| !s.is_empty()));
    }
    let mut options: Vec<_> = LETTERS
        .iter()
        .map(|k| fields.get(k).copied().unwrap_or(""))
        .collect();
    while options.last() == Some(&"") {
        options.pop();
    }
    if fields["type"] == "fill" && options.is_empty() {
        row["answers"] = json!(fields["answer"].split('|').collect::<Vec<_>>());
    } else {
        row["options"] = json!(options);
        row["answer"] = json!(fields["answer"]);
    }
    row
}

fn plain(v: &Value, limit: usize, error: &'static str) -> Result<String, &'static str> {
    let s = v.as_str().ok_or(error)?.trim_matches(js_space);
    if s.is_empty() || s.encode_utf16().count() > limit || s.chars().any(forbidden) {
        return Err(error);
    }
    Ok(s.into())
}

pub(super) fn item(
    rules: &Resources,
    lang: Language,
    mut raw: Value,
) -> Result<(String, Value), &'static str> {
    let id = raw["id"].as_str().ok_or(BAD_ROW)?.trim_matches(js_space);
    if id.is_empty() || id.encode_utf16().count() > 160 || id.chars().any(char::is_control) {
        return Err(BAD_ROW);
    }
    let id = id.to_owned();
    match raw["language"].as_str() {
        Some("en" | "ja" | "ko") if raw["language"] != lang.code() => {
            return Err("题目语种与当前学习语种不一致");
        }
        Some("en" | "ja" | "ko") => (),
        _ => return Err(BAD_ROW),
    }
    let choice = match raw["type"].as_str() {
        Some("choice") => true,
        Some("fill") => false,
        _ => return Err("仅支持 choice 单选和 fill 填空"),
    };
    rules
        .validate("assessmentSkill", &raw["skillId"])
        .map_err(|_| "题目字段无效，请检查 skillId")?;
    for (field, max, err) in [
        ("passage", 8000, "题目字段无效，请检查 passage"),
        ("prompt", 1000, "题目字段无效，请检查 prompt"),
        ("level", 40, "题目字段无效，请检查 level"),
    ] {
        if field != "prompt" && raw[field].is_null() {
            raw[field] = Value::Null;
        } else {
            raw[field] = json!(plain(&raw[field], max, err)?);
        }
    }
    let (key, min, max, err) = if choice {
        ("options", 2, 8, BAD_OPTIONS)
    } else {
        ("answers", 1, 10, BAD_ANSWER)
    };
    let values = raw[key]
        .as_array()
        .filter(|a| (min..=max).contains(&a.len()))
        .ok_or(err)?;
    let values = values
        .iter()
        .map(|v| plain(v, 500, err))
        .collect::<Result<Vec<_>, _>>()?;
    if choice && !raw["answer"].as_str().is_some_and(|s| LETTERS.contains(&s)) {
        return Err(BAD_ANSWER);
    }
    raw[key] = json!(values);
    raw["explanation"] = json!(plain(&raw["explanation"], 2000, "缺少有效解析")?);
    let obj = raw.as_object_mut().ok_or(BAD_ROW)?;
    obj.remove("id");
    obj.remove("language");
    rules
        .validate("content", &raw)
        .map_err(|_| "包含不支持的题目字段")?;
    item::validate(&raw, lang)?;
    Ok((id, raw))
}
