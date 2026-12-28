//! Dictionary-only sampling. Keep the Gateway's bounded random candidate pool
//! and prefer the requested kana script before filling remaining slots.
use super::{Catalog, PrepareError};
use crate::desktop::{Error, cards::Language};
use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Preference {
    Hiragana,
    Katakana,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WordRequest {
    pub language: Language,
    count: usize,
    pub script: Option<Preference>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    id: String,
    entry_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    headword: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kana: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    korean: Option<String>,
    meanings: Vec<String>,
    audio_text: String,
    source_label: String,
}

const CANDIDATES: &str = "SELECT e.id,e.headword,e.reading,e.meanings_json,e.source_label
    FROM local_dictionary_entries e
    WHERE e.language=?1 AND NOT EXISTS (
        SELECT 1 FROM dictionary_sources s WHERE s.enabled=0 AND
        s.id IN (e.source_id, substr(e.id,1,instr(e.id,':')-1))
    )";

fn map_word(row: &Row<'_>, lang: Language) -> rusqlite::Result<Option<Word>> {
    let headword: String = row.get(1)?;
    let mut meanings: Vec<String> =
        serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or_default();
    meanings.retain(|m| !m.trim().is_empty());
    if meanings.is_empty() || headword.trim().is_empty() {
        return Ok(None);
    }
    meanings.truncate(3);
    let (prefix, text) = match lang {
        Language::Ja => {
            let Some(reading) = row.get::<_, Option<String>>(2)? else {
                return Ok(None);
            };
            if !reading
                .chars()
                .all(|c| matches!(c, '\u{3040}'..='\u{30ff}') || c.is_whitespace())
                || !reading.chars().any(|c| matches!(c,'ぁ'..='ゖ'|'ァ'..='ヺ'))
            {
                return Ok(None);
            }
            ("kw", reading)
        }
        Language::Ko => {
            if !headword.chars().all(|c| {
                matches!(c,'가'..='힣'|'\u{3130}'..='\u{318f}'|'·'|'・') || c.is_whitespace()
            }) || !headword
                .chars()
                .any(|c| matches!(c,'가'..='힣'|'\u{3130}'..='\u{318f}'))
            {
                return Ok(None);
            }
            ("hw", headword.clone())
        }
        Language::En => return Ok(None),
    };
    Ok(Some(Word {
        id: format!("{prefix}_{:032x}", fastrand::u128(..)),
        entry_id: row.get(0)?,
        kana: (lang == Language::Ja).then(|| text.clone()),
        headword: (lang == Language::Ja).then_some(headword),
        korean: (lang == Language::Ko).then(|| text.clone()),
        meanings,
        audio_text: text,
        source_label: row.get(4)?,
    }))
}

pub(super) fn valid_word(db: &Connection, lang: Language, id: &str) -> Result<bool, Error> {
    let mut query = db.prepare(&format!("{CANDIDATES} AND e.id=?2"))?;
    let mut rows = query.query(params![lang.code(), id])?;
    match rows.next()? {
        Some(r) => Ok(map_word(r, lang)?.is_some()),
        None => Ok(false),
    }
}

impl Catalog {
    pub fn drill_words(
        &self,
        path: &Path,
        request: WordRequest,
    ) -> Result<Vec<Word>, PrepareError> {
        let WordRequest {
            language,
            count,
            script,
        } = request;
        if language == Language::En || (language == Language::Ko && script.is_some()) {
            return Err(Error::Invalid.into());
        }
        let count = count.clamp(1, 20);
        let db = self.checked_reader(path)?;
        let mut q = db.prepare(&format!("{CANDIDATES} ORDER BY random() LIMIT ?2"))?;
        let mut rows = q.query(params![language.code(), (count * 4 + 5).min(50) as i64])?;
        let mut words = Vec::new();
        while let Some(row) = rows.next()? {
            if let Some(word) = map_word(row, language)? {
                words.push(word);
            }
        }
        if words.is_empty() {
            return Err(Error::NotFound.into());
        }
        if language == Language::Ja {
            words.sort_by_key(|w| {
                !w.audio_text
                    .chars()
                    .any(|c| match script.unwrap_or(Preference::Hiragana) {
                        Preference::Hiragana => matches!(c, '\u{3040}'..='\u{309f}'),
                        Preference::Katakana => matches!(c, '\u{30a0}'..='\u{30ff}'),
                    })
            });
        }
        words.truncate(count);
        Ok(words)
    }
}
