//! Search the same Japanese pitch benchmarks that the curriculum tool exports.
use super::{catalog::Catalog, vocabulary_card::trimmed};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Word {
    kanji: String,
    kana: String,
    meaning: String,
    pitch_type: String,
    pitch_pattern: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    #[serde(flatten)]
    word: Word,
    id: String,
    romaji: String,
    mora_list: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contrast_pair: Option<Word>,
    tip: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Matches<'a> {
    query: String,
    pitch_entries: Vec<&'a Entry>,
}

impl Catalog {
    pub fn pitch_lexicon(&self, query: &str) -> Matches<'_> {
        let key = trimmed(query).to_lowercase();
        let pitch_entries = self
            .pitch
            .iter()
            .filter(|e| {
                e.word.kanji.contains(&key)
                    || e.word.kana.contains(&key)
                    || e.romaji.to_lowercase().contains(&key)
                    || e.word.meaning.to_lowercase().contains(&key)
            })
            .collect();
        Matches {
            query: query.into(),
            pitch_entries,
        }
    }
}
