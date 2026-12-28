//! Immutable course material comes from the installed database, or the very
//! same build-time seeds on review-only stores whose course tables are empty.
mod coach;
pub use coach::Query;
mod drills;
mod words;
pub use drills::{Answer, Receipt};
pub use words::{Word, WordRequest};
mod lessons;
mod queue;
pub use lessons::{Completion, Lesson};
pub use queue::Queue;

use super::catalog::{Catalog, PrepareError};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
pub(super) struct Curriculum {
    kana: Vec<Kana>,
    hangul: Vec<Hangul>,
    lessons: Vec<lessons::Content>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kana {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    hiragana: String,
    katakana: String,
    romaji: String,
    row: String,
    col: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mnemonic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    learning_guide: Option<serde_json::Value>,
    audio_text: String,
    sort_order: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hangul {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    jamo: String,
    name: String,
    romanization: String,
    row: String,
    col: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mnemonic: Option<String>,
    audio_text: String,
    sort_order: i64,
}

impl Catalog {
    fn kana_rows(&self, db: &Connection) -> Result<Vec<Kana>, PrepareError> {
        let mut q = db.prepare(
            "SELECT id,type,hiragana,katakana,romaji,row,col,mnemonic,
            learning_guide_json,audio_text,sort_order FROM curriculum_kana ORDER BY sort_order",
        )?;
        let mut rows = q
            .query_map([], |r| {
                Ok(Kana {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    hiragana: r.get(2)?,
                    katakana: r.get(3)?,
                    romaji: r.get(4)?,
                    row: r.get(5)?,
                    col: r.get(6)?,
                    mnemonic: r.get::<_, Option<String>>(7)?.filter(|v| !v.is_empty()),
                    learning_guide: r
                        .get::<_, Option<String>>(8)?
                        .and_then(|raw| serde_json::from_str(&raw).ok()),
                    audio_text: r.get(9)?,
                    sort_order: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            rows = self.curriculum.kana.clone();
            rows.sort_by_key(|k| k.sort_order);
        }
        Ok(rows)
    }
    pub fn kana(&self, path: &Path, kind: Option<&str>) -> Result<Vec<Kana>, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut rows = self.kana_rows(&db)?;
        if let Some(filter) = kind.filter(|s| !s.is_empty()) {
            rows.retain(|k| k.kind == filter);
        }
        Ok(rows)
    }
    pub fn hangul(&self, path: &Path, kind: Option<&str>) -> Result<Vec<Hangul>, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut q = db.prepare(
            "SELECT id,type,jamo,name,romanization,row,col,mnemonic,audio_text,sort_order
            FROM curriculum_hangul ORDER BY sort_order",
        )?;
        let mut rows = q
            .query_map([], |r| {
                Ok(Hangul {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    jamo: r.get(2)?,
                    name: r.get(3)?,
                    romanization: r.get(4)?,
                    row: r.get(5)?,
                    col: r.get(6)?,
                    mnemonic: r.get(7)?,
                    audio_text: r.get(8)?,
                    sort_order: r.get(9)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            rows = self.curriculum.hangul.clone();
            rows.sort_by_key(|h| h.sort_order);
        }
        if let Some(filter) = kind.filter(|s| !s.is_empty()) {
            rows.retain(|h| h.kind == filter);
        }
        Ok(rows)
    }
}
