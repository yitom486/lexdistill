//! Read the same recent window as the Gateway. The tool ranks only this window by frequency.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    millis,
};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentTerms {
    user_id: String,
    language: Language,
    terms: Vec<Term>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Term {
    user_id: String,
    language: Language,
    term_key: String,
    headword: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    status: String,
    exposure_count: u32,
    lookup_count: u32,
    read_count: u32,
    first_seen_at: String,
    last_seen_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    flashcard_id: Option<String>,
}

impl RecentTerms {
    pub(super) fn summary(self, min_exposures: u32, limit: usize) -> serde_json::Value {
        use serde_json::json;
        let seen = self.terms.len();
        let collected = self.terms.iter().filter(|t| t.status != "new").count();
        let mut terms: Vec<_> = self
            .terms
            .into_iter()
            .filter(|t| t.status == "new" && t.exposure_count >= min_exposures)
            .collect();
        // Stable ties keep the original recency order.
        terms.sort_by_key(|t| std::cmp::Reverse(t.exposure_count));
        let total = terms.len();
        let hot:Vec<_>=terms.into_iter().take(limit).map(|t|{
            let mut row=json!({"headword":t.headword,"exposureCount":t.exposure_count,"lastSeenAt":t.last_seen_at});
            if let Some(reading)=t.reading{row["reading"]=json!(reading)}
            row
        }).collect();
        json!({"language":self.language,"seen":seen,"collected":collected,"uncollectedHot":total,"hot":hot})
    }
}

impl Catalog {
    pub fn encountered_terms(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        limit: i64,
    ) -> Result<RecentTerms, PrepareError> {
        Ok(read(&self.checked_reader(path)?, user, language, limit)?)
    }
}

fn read(db: &Connection, user: &str, language: Language, limit: i64) -> Result<RecentTerms, Error> {
    let user = user.trim();
    if user.is_empty() {
        return Err(Error::Invalid);
    }
    let mut stmt = db.prepare(
        "SELECT term_key, headword, NULLIF(reading,''), status, exposure_count,
                lookup_count, read_count, first_seen_at, last_seen_at, NULLIF(flashcard_id,'')
         FROM encountered_terms WHERE user_id=?1 AND language=?2
         ORDER BY last_seen_at DESC, rowid DESC LIMIT ?3",
    )?;
    let mut rows = stmt.query(params![user, language.code(), limit.clamp(1, 100)])?;
    let mut terms = Vec::new();
    while let Some(row) = rows.next()? {
        let status: String = row.get(3)?;
        let term = Term {
            user_id: user.into(),
            language,
            term_key: row.get(0)?,
            headword: row.get(1)?,
            reading: row.get(2)?,
            // As in toEncounteredTerm, old unknown statuses carry no collection claim.
            status: match status.as_str() {
                "collected" | "reviewing" | "mastered" => status,
                _ => "new".into(),
            },
            exposure_count: row.get(4)?,
            lookup_count: row.get(5)?,
            read_count: row.get(6)?,
            first_seen_at: row.get(7)?,
            last_seen_at: row.get(8)?,
            flashcard_id: row.get(9)?,
        };
        if term.term_key.trim().is_empty()
            || term.headword.trim().is_empty()
            || term.exposure_count == 0
            || u64::from(term.lookup_count) + u64::from(term.read_count)
                > u64::from(term.exposure_count)
            || millis(&term.first_seen_at).is_none()
            || millis(&term.last_seen_at).is_none()
        {
            return Err(Error::Invalid);
        }
        terms.push(term);
    }
    Ok(RecentTerms {
        user_id: user.into(),
        language,
        terms,
    })
}
