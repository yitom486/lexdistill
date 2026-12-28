//! Exact dictionary checks for the first eight distinct forms, in analyzer order.
use super::{COLUMNS, Entry, decode};
use crate::desktop::cards::Language;
use lexdistill_core::morphology::{Candidate, Pos, Rules};
use rusqlite::{Connection, params};
use std::collections::HashMap;

fn groups(candidates: &[Candidate]) -> Vec<(&str, Vec<&Candidate>)> {
    let mut forms: Vec<(&str, Vec<&Candidate>)> = Vec::new();
    for candidate in candidates {
        if let Some((_, paths)) = forms.iter_mut().find(|(base, _)| *base == candidate.base) {
            paths.push(candidate);
        } else if forms.len() < 8 {
            forms.push((&candidate.base, vec![candidate]));
        }
    }
    forms
}

fn score(label: &str, candidate: &Candidate) -> (u8, u8) {
    let rank = if label.trim().is_empty() {
        1
    } else if Pos::of_label(label) == candidate.pos {
        0
    } else {
        2
    };
    (rank, candidate.depth)
}

fn annotate(entry: &mut Entry, query: &str, paths: &[&Candidate]) {
    let label = entry.part_of_speech.as_deref().unwrap_or_default();
    let candidate = paths
        .iter()
        .min_by_key(|c| score(label, c))
        .expect("each form has a candidate");
    entry.morph_rank = score(label, candidate);
    let verb = if entry.language == Language::En {
        "还原为"
    } else {
        "活用自"
    };
    let mut note = format!(
        "「{query}」{verb}「{}」（{}·{}）",
        candidate.base,
        candidate.note,
        candidate.pos.name()
    );
    if entry.morph_rank.0 == 2 {
        note.push_str(&format!("（词条词性：{label}，仅供参考）"));
    }
    entry.inflection_note = Some(note);
}

pub(super) fn matches(
    db: &Connection,
    rules: &Rules,
    language: Language,
    query: &str,
    limit: i64,
) -> rusqlite::Result<Vec<Entry>> {
    let candidates = match language {
        Language::En => rules.english(query),
        Language::Ja => rules.japanese(query),
        Language::Ko => rules.korean(query),
    };
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = db.prepare(&format!(
        "SELECT {COLUMNS} FROM local_dictionary_entries e
         WHERE language=?1 AND (headword=?2 OR reading=?2) LIMIT ?3"
    ))?;
    let mut positions = HashMap::<String, usize>::new();
    let mut hits = Vec::<Entry>::new();
    for (base, paths) in groups(&candidates) {
        let rows = stmt.query_map(params![language.code(), base, limit], |row| {
            decode(row, language)
        })?;
        for row in rows {
            let mut entry = row?;
            annotate(&mut entry, query, &paths);
            // One row can match different forms via headword and reading. Keep
            // its first position, replacing only the annotation for a better path.
            if let Some(&index) = positions.get(&entry.id) {
                if entry.morph_rank < hits[index].morph_rank {
                    hits[index] = entry;
                }
            } else {
                positions.insert(entry.id.clone(), hits.len());
                hits.push(entry);
            }
        }
    }
    Ok(hits)
}
