use super::{
    Catalog, Error, Result,
    analysis::{Index, SOUND},
    archive::Package,
    media::Media,
};
use crate::desktop::{
    batch::{Content, initial_schedule},
    cards::Language,
    collected_term::limited,
    timestamp, writer,
};
use indexmap::IndexSet;
use regex::Regex;
use rusqlite::TransactionBehavior;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Import {
    file_path: PathBuf,
    digest: String,
    language: Language,
    deck_names: Vec<String>,
    max_notes: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    digest: String,
    language: Language,
    user_id: String,
    created: usize,
    skipped_duplicate: usize,
    skipped_empty: usize,
    media_stored: usize,
    media_skipped: usize,
    decks: Vec<String>,
    truncated: bool,
}

static HTML: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());
static IMAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<img[^>]+src="([^"]+)""#).unwrap());
fn clean(s: &str, max: usize) -> String {
    let decoded = HTML
        .replace_all(s, "")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    limited(
        &decoded.split_whitespace().collect::<Vec<_>>().join(" "),
        max,
    )
}
struct Candidate {
    deck: String,
    front: String,
    back: String,
    tags: Vec<String>,
    refs: Vec<String>,
}

fn selected(package: &Package, req: &Import, report: &mut Imported) -> Result<Vec<Candidate>> {
    let index = Index::load(package)?;
    let filter: HashSet<&str> = req.deck_names.iter().map(String::as_str).collect();
    let max = req.max_notes.unwrap_or(5000);
    if !(1..=5000).contains(&max) || filter.is_empty() || filter.len() != req.deck_names.len() {
        return Err(Error::Selection);
    }
    let mut matches = HashSet::new();
    let mut q = package.db.prepare("SELECT id,tags,flds FROM notes")?;
    let mut rows = q.query([])?;
    let mut result = Vec::new();
    let mut processed = 0;
    let mut refs_left = 100_000usize;
    while let Some(row) = rows.next()? {
        let deck = index.deck(row.get(0)?);
        if !filter.contains(deck) {
            continue;
        }
        matches.insert(deck);
        if processed == max {
            report.truncated = true;
            continue;
        }
        processed += 1;
        let fields: String = row.get(2)?;
        let (first, rest) = fields.split_once('\x1f').unwrap_or((&fields, ""));
        let front = clean(first, 2000);
        if front.is_empty() {
            report.skipped_empty += 1;
            continue;
        }
        let back = clean(&rest.replace('\x1f', "\n"), 8000);
        let mut tags = vec![format!("Anki 导入：{deck}")];
        tags.extend(
            row.get::<_, String>(1)?
                .split_whitespace()
                .take(15)
                .map(|s| limited(s, 256)),
        );
        let mut refs = Vec::new();
        for m in SOUND
            .captures_iter(&fields)
            .chain(IMAGE.captures_iter(&fields))
        {
            refs_left = refs_left.checked_sub(1).ok_or(Error::Archive)?;
            if m[1].len() > 1024 {
                return Err(Error::Invalid);
            }
            refs.push(m[1].to_owned());
        }
        result.push(Candidate {
            deck: deck.into(),
            back: if back.is_empty() { front.clone() } else { back },
            front,
            tags,
            refs,
        });
    }
    if matches != filter {
        return Err(Error::Selection);
    }
    Ok(result)
}

impl Catalog {
    pub fn import_apkg(
        &self,
        path: &Path,
        user: &str,
        media_root: &Path,
        req: Import,
        now_ms: i64,
    ) -> Result<Imported> {
        if user.trim().is_empty() || !fs::symlink_metadata(path)?.is_file() {
            return Err(Error::Invalid);
        }
        let mut package = Package::open(&req.file_path, Some(&req.digest))?;
        let mut report = Imported {
            digest: req.digest.clone(),
            language: req.language,
            user_id: user.to_owned(),
            created: 0,
            skipped_duplicate: 0,
            skipped_empty: 0,
            media_skipped: 0,
            media_stored: 0,
            decks: Vec::new(),
            truncated: false,
        };
        let notes = selected(&package, &req, &mut report)?;
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let mut media = Media::default();
        let mut seen = tx
            .prepare("SELECT front FROM flashcards WHERE user_id=?1")?
            .query_map([user], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        let schedule = initial_schedule(now_ms)?;
        let now = timestamp(now_ms)?;
        let mut decks = IndexSet::new();
        for note in notes {
            if !seen.insert(note.front.clone()) {
                report.skipped_duplicate += 1;
                continue;
            }
            for name in &note.refs {
                if media.save(&tx, &mut package, media_root, &note.deck, name, &now)? {
                    report.media_stored += 1;
                } else {
                    report.media_skipped += 1;
                }
            }
            let id = format!("card_apkg_{:032x}", fastrand::u128(..));
            Content::vocabulary(id, note.front, note.back, note.tags).save(
                &tx,
                user,
                req.language.code(),
                &schedule,
            )?;
            decks.insert(note.deck);
            report.created += 1;
        }
        report.decks = decks.into_iter().collect();
        tx.commit()?;
        media.commit();
        Ok(report)
    }
}
