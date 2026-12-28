//! Anki settings are shared. Cards are scoped to the local learner.
use super::{Catalog, FormatError, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::path::Path;

pub const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:8765";

#[derive(Serialize, PartialEq)]
pub struct Settings {
    pub enabled: bool,
    pub endpoint: String,
}

fn settings(db: &Connection) -> Result<Settings> {
    Ok(db
        .query_row(
            "SELECT enabled, endpoint FROM anki_settings WHERE id='default'",
            [],
            |row| {
                Ok(Settings {
                    enabled: row.get::<_, i64>(0)? == 1,
                    endpoint: row.get(1)?,
                })
            },
        )
        .optional()?
        .unwrap_or_else(|| Settings {
            enabled: false,
            endpoint: DEFAULT_ENDPOINT.into(),
        }))
}

impl Catalog {
    pub fn anki_settings(&self, path: &Path) -> Result<Settings> {
        settings(&self.checked_reader(path)?)
    }

    pub fn update_anki_settings(
        &self,
        path: &Path,
        now_ms: i64,
        update: impl FnOnce(&mut Settings) -> Result<()>,
    ) -> Result<Settings> {
        self.asset_write(path, now_ms, |tx, now|{
            let mut next=settings(tx)?;
            update(&mut next)?;
            let changed=tx.execute(
                "INSERT INTO anki_settings(id,enabled,endpoint,updated_at) VALUES('default',?1,?2,?3)
                 ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,endpoint=excluded.endpoint,updated_at=excluded.updated_at",
                params![next.enabled,next.endpoint,now])?;
            if changed!=1 || settings(tx)?!=next {
                return Err(FormatError::Invalid("Anki 设置未保存，请重新读取。".into()));
            }
            Ok(next)
        })
    }
}

use super::{
    Fields,
    render::{self, Entry},
};
use serde_json::Value;

pub struct Note {
    pub format_id: String,
    pub deck_name: String,
    pub model_name: String,
    pub tags: Vec<String>,
    pub language: String,
    format: super::Format,
    entry: Entry,
}

impl Note {
    pub fn template(&self) -> (&str, &str, &str) {
        (
            &self.format.front_template,
            &self.format.back_template,
            &self.format.css,
        )
    }
    pub fn speech(&self) -> &str {
        self.entry
            .reading
            .as_deref()
            .unwrap_or(&self.entry.headword)
    }
    pub fn fields(&self, audio: Option<&str>) -> Result<Fields> {
        let mut fields =
            render::render_with_audio(&self.format, &self.entry, audio.unwrap_or_default())?.fields;
        if let Some(sound) = audio
            && !self.format.fields.values().any(|f| f.contains("{audio}"))
        {
            // The shipped five-field model has no Audio column. Do not send a discarded field.
            if let Some(value) = fields.get_mut("Audio") {
                value.push_str(sound);
            } else if self.format_id == "study-basic"
                && self.format.back_template.contains("{{Meaning}}")
                && let Some(value) = fields.get_mut("Meaning")
            {
                value.push_str(sound);
            } else {
                return Err(FormatError::Invalid(
                    "模板没有可用的音频字段，请先添加 {audio} 标记。".into(),
                ));
            }
        }
        Ok(fields)
    }
}

impl Catalog {
    pub fn anki_note(
        &self,
        path: &Path,
        owner: &str,
        card_id: &str,
        format_id: &str,
    ) -> Result<Note> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let (entry, language, tags) = source(&tx, owner, card_id)?;
        let mut format = self.resolve_format(&tx, format_id)?;
        format.normalize()?;
        if let Some(issue) = render::issues(&format)?.into_iter().next() {
            return Err(FormatError::Invalid(issue));
        }
        Ok(Note {
            format_id: format.id.clone(),
            deck_name: format
                .deck_name
                .clone()
                .unwrap_or_else(|| "LexDistill".into()),
            model_name: format
                .model_name
                .clone()
                .unwrap_or_else(|| "LexDistill Basic".into()),
            format,
            entry,
            tags,
            language,
        })
    }
}

pub(super) fn source(
    db: &Connection,
    owner: &str,
    card_id: &str,
) -> Result<(Entry, String, Vec<String>)> {
    let mut tags = vec!["lexdistill".to_owned()];
    let (mut entry, language, source_id, vocabulary_id, examples) = db
        .query_row(
            "SELECT front,back,phonetic,language,source_entry_id,vocabulary_id,examples_json
         FROM flashcards WHERE user_id=?1 AND id=?2",
            params![owner, card_id],
            |row| {
                Ok((
                    Entry {
                        headword: row.get(0)?,
                        meanings: vec![row.get(1)?],
                        reading: row.get::<_, Option<String>>(2)?.filter(|s| !s.is_empty()),
                        ..Entry::default()
                    },
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| FormatError::Invalid("该生词卡不存在或不属于你。".into()))?;
    let owned = vocabulary_id.is_some_and(|id| !id.is_empty());
    if owned {
        entry.sentence = serde_json::from_str::<Value>(&examples)
            .ok()
            .and_then(|items| items[0]["text"].as_str().map(String::from));
    }
    let Some(id) = source_id.filter(|id| !id.is_empty()) else {
        return Ok((entry, language, tags));
    };
    let mut query = db.prepare(
        "SELECT headword,reading,romanization,meanings_json,pronunciation_json,source_label
        FROM local_dictionary_entries WHERE id=?1 AND language=?2",
    )?;
    let mut rows = query.query(params![id, language])?;
    let Some(row) = rows.next()? else {
        return Ok((entry, language, tags));
    };
    let headword: String = row.get(0)?;
    let reading = row
        .get::<_, Option<String>>(1)?
        .or(row.get(2)?)
        .filter(|s| !s.is_empty());
    if owned {
        entry.reading = entry.reading.or(reading);
    } else {
        entry.headword = headword.clone();
        entry.reading = reading.or(entry.reading);
        if let Ok(raw) = serde_json::from_str::<Vec<Value>>(&row.get::<_, String>(3)?) {
            let meanings: Vec<_> = raw
                .iter()
                .filter_map(|m| m.as_str().map(String::from))
                .collect();
            if !meanings.is_empty() {
                entry.meanings = meanings;
            }
        }
    }
    if let Some(raw) = row.get::<_, Option<String>>(4)?
        && let Ok(data) = serde_json::from_str::<Value>(&raw)
    {
        entry.pitch_label = data["pitch"]["label"].as_str().map(String::from);
        if entry.reading.is_some() {
            entry.pitch_positions = data["pitch"]["positions"].as_array().map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_f64)
                    .filter(|x| *x >= 0.)
                    .collect()
            });
        }
    }
    let label: String = row.get(5)?;
    if !label.is_empty() {
        tags.push(label);
    }
    entry.frequency=db.query_row("SELECT min(freq_value) FROM (SELECT freq_value FROM dictionary_term_meta WHERE term=?1 AND language=?2 LIMIT 8)",
        params![headword,language],|r|r.get::<_,Option<f64>>(0)).ok().flatten();
    Ok((entry, language, tags))
}
