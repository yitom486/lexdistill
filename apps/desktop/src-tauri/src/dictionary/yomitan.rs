//! Only read supported bank files. No archive member is extracted to the filesystem.
use super::{Catalog, Content, Entry};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
};
use zip::ZipArchive;

fn gloss(node: &Value, out: &mut Vec<String>) {
    if out.len() >= 4 || node["type"] == "image" {
        return;
    }
    let text = if node["type"] == "text" {
        node["text"].as_str()
    } else {
        node.as_str()
    };
    if let Some(t) = text {
        let clean = t.split_whitespace().collect::<Vec<_>>().join(" ");
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
        }
    } else if let Some(children) = node["content"].as_array() {
        for child in children {
            gloss(child, out);
        }
    }
}

fn term(c: &Catalog, row: &Value, id: String, kanji: bool) -> Option<Entry> {
    let word = row[0].as_str()?.trim();
    if word.is_empty() {
        return None;
    }
    let mut meanings = Vec::new();
    let (reading, pos) = if kanji {
        meanings.extend(
            row[4]
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .take(4)
                .map(str::to_owned),
        );
        (
            row[2]
                .as_str()
                .unwrap_or_default()
                .split_whitespace()
                .next()
                .unwrap_or_default(),
            "kanji".to_owned(),
        )
    } else {
        for node in row[5].as_array()? {
            gloss(node, &mut meanings);
        }
        let reading = row[1].as_str().filter(|v| *v != word).unwrap_or_default();
        let tag = row[7]
            .as_str()
            .unwrap_or_default()
            .split_whitespace()
            .next()
            .unwrap_or_default();
        (reading, c.dictionary_pos("yomitan-zip", tag))
    };
    (!meanings.is_empty()).then(|| Entry {
        id,
        word: word.into(),
        reading: reading.into(),
        meanings,
        pos,
        ..Entry::default()
    })
}

fn meta(content: &mut Content, row: &Value) {
    let Some(word) = row[0].as_str().filter(|w| !w.trim().is_empty()) else {
        return;
    };
    let data = &row[2];
    let reading = data["reading"].as_str().unwrap_or_default();
    let key = (word.to_owned(), reading.to_owned());
    match row[1].as_str() {
        Some("freq") => {
            let value = data
                .as_f64()
                .or_else(|| data["frequency"].as_f64())
                .or_else(|| data["frequency"].as_str()?.trim().parse().ok());
            if let Some(v) = value.filter(|v| v.is_finite()) {
                content
                    .meta
                    .entry(key)
                    .or_default()
                    .frequency
                    .get_or_insert(v);
            }
        }
        Some("pitch") => {
            let Some(pitches) = data["pitches"].as_array() else {
                return;
            };
            let positions: Vec<_> = pitches
                .iter()
                .filter_map(|p| p.as_u64().or_else(|| p["position"].as_u64()))
                .collect();
            if positions.is_empty() {
                return;
            }
            let label = positions
                .iter()
                .map(|n| {
                    ["⓪", "①", "②", "③", "④", "⑤", "⑥"]
                        .get(*n as usize)
                        .map_or_else(|| n.to_string(), |s| s.to_string())
                })
                .collect::<Vec<_>>()
                .join("/");
            content
                .meta
                .entry(key)
                .or_default()
                .pitch
                .get_or_insert_with(|| {
                    json!({"pitch":{"reading":reading,"positions":positions,"label":label}})
                        .to_string()
                });
        }
        _ => {}
    }
}

fn bank(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(".json"))
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

pub fn parse(
    c: &Catalog,
    bytes: &[u8],
) -> Result<(String, String, Content), Box<dyn std::error::Error>> {
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut files = BTreeMap::new();
    let mut remaining = 512 * 1024 * 1024u64;
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i)?;
        let name = file.name().rsplit('/').next().unwrap_or_default();
        if name != "index.json"
            && !["term_bank_", "term_meta_bank_", "kanji_bank_"]
                .iter()
                .any(|p| bank(name, p))
        {
            continue;
        }
        if file.size() > remaining
            || file.enclosed_name().is_none()
            || files.insert(name.to_owned(), i).is_some()
        {
            return Err("词典文件重复、路径异常或解压后过大".into());
        }
        remaining -= file.size();
    }
    let mut read = |i: usize| -> Result<Value, Box<dyn std::error::Error>> {
        let file = zip.by_index(i)?;
        let size = file.size();
        let mut buf = Vec::new();
        file.take(size + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 != size {
            return Err("词典文件长度不符".into());
        }
        Ok(serde_json::from_slice(
            buf.strip_prefix(&[239, 187, 191]).unwrap_or(&buf),
        )?)
    };
    let index = read(files.remove("index.json").ok_or("缺少 index.json")?)?;
    if index["format"] != 3 && index["format"] != "3" {
        return Err("需要 Yomitan bank v3".into());
    }
    let title = index["title"].as_str().ok_or("缺少标题")?;
    let revision = index["revision"].as_str().ok_or("缺少版本")?;
    if title.trim().is_empty() || revision.trim().is_empty() {
        return Err("空标题或版本".into());
    }
    let mut content = Content::default();
    let mut terms = 0;
    let mut kanji = Vec::new();
    for (name, i) in files {
        let raw = read(i)?;
        let rows = raw.as_array().ok_or("bank 内容无效")?;
        if bank(&name, "term_meta_bank_") {
            for row in rows {
                meta(&mut content, row);
            }
        } else if bank(&name, "kanji_bank_") {
            for row in rows {
                if let Some(e) = term(c, row, format!("yt-k{}", kanji.len()), true) {
                    kanji.push(e);
                }
            }
        } else {
            let start = content.entries.len();
            for row in rows {
                if let Some(e) = term(
                    c,
                    row,
                    format!("yt-t{terms}-{}", content.entries.len() - start),
                    false,
                ) {
                    content.entries.push(e);
                }
            }
            terms += 1;
        }
    }
    content.entries.extend(kanji);
    Ok((title.into(), revision.into(), content))
}
