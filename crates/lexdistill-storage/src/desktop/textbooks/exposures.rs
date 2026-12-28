//! Confirm the displayed vocabulary against the current chapter before recording it.
use super::{Error, timestamp};
use crate::desktop::{cards::Language, changed, collected_term::limited, vocabulary_card::trimmed};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Term {
    headword: String,
    #[serde(default)]
    reading: String,
}

fn vocabulary(
    db: &Connection,
    doc: &str,
    lesson: &str,
    legacy: Option<String>,
    limit: usize,
) -> Result<Vec<Term>, Error> {
    if let Some(raw) = legacy {
        let node: Value = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
        // The legacy projection prefers structured lesson content over its old flat vocabulary.
        let (words, word, reading) = if node["content"].is_object() {
            (&node["content"]["vocabularies"], "surface", "reading")
        } else {
            (&node["vocabularies"], "kanji", "kana")
        };
        return words
            .as_array()
            .ok_or(Error::Invalid)?
            .iter()
            .take(limit)
            .map(|v| {
                Ok(Term {
                    headword: v[word].as_str().ok_or(Error::Invalid)?.into(),
                    reading: v[reading].as_str().unwrap_or_default().into(),
                })
            })
            .collect();
    }
    let mut stmt = db.prepare(
        "SELECT g.word,coalesce(g.reading,'') FROM textbook_vocabulary v
        JOIN global_vocabulary g ON g.id=v.vocabulary_id
        JOIN documents d ON d.id=v.document_id AND g.user_id=d.user_id AND g.language=d.language
        WHERE v.document_id=?1 AND v.chapter_id=?2 ORDER BY v.ord LIMIT ?3",
    )?;
    Ok(stmt
        .query_map(params![doc, lesson, limit as i64], |r| {
            Ok(Term {
                headword: r.get(0)?,
                reading: r.get(1)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

pub(in crate::desktop) enum Batch<'a> {
    Offline(&'a [Term]),
    Gateway(&'a [Term]),
}

pub(in crate::desktop) fn record(
    db: &Connection,
    user: &str,
    doc: &str,
    lesson: &str,
    language: Language,
    batch: Batch<'_>,
    ms: i64,
) -> Result<Value, Error> {
    // The offline reader submits its full 30-word page. The HTTP caller may
    // submit a shorter prefix or up to 50 words. Both must match the lesson.
    let (terms, limit) = match batch {
        Batch::Offline(terms) => (terms, 30),
        Batch::Gateway(terms) => (terms, terms.len().min(50)),
    };
    if doc.trim().is_empty()
        || doc.trim() != doc
        || doc.encode_utf16().count() > 128
        || lesson.trim().is_empty()
        || lesson.trim() != lesson
        || lesson.encode_utf16().count() > 128
        || !(1..=limit).contains(&terms.len())
    {
        return Err(Error::Invalid);
    }
    let (lang, legacy) = super::visible_lesson(db, user, doc, lesson)?;
    if lang != language.code() || vocabulary(db, doc, lesson, legacy, limit)? != terms {
        return Err(Error::Stale);
    }
    let now = timestamp(ms)?;
    let source = format!("{doc}/{lesson}");
    // Keep the same UTC day and document reference as Gateway. The IMMEDIATE transaction
    // covers both this lookup and every counter and occurrence below.
    let skipped = db
        .prepare(
            "SELECT 1 FROM term_occurrences WHERE user_id=?1 AND language=?2
        AND document_id=?3 AND source='reading' AND created_at>=?4 LIMIT 1",
        )?
        .exists(params![
            user,
            lang,
            source,
            format!("{}T00:00:00.000Z", &now[..10])
        ])?;
    if !skipped {
        let mut upsert = db.prepare(
            "INSERT INTO encountered_terms(user_id,language,term_key,headword,reading,status,
            exposure_count,lookup_count,read_count,first_seen_at,last_seen_at)
            VALUES(?1,?2,?3,?4,nullif(?5,''),'new',1,0,1,?6,?6)
            ON CONFLICT(user_id,language,term_key) DO UPDATE SET exposure_count=exposure_count+1,
            read_count=read_count+1,last_seen_at=excluded.last_seen_at",
        )?;
        let mut audit=db.prepare("INSERT INTO term_occurrences(id,user_id,language,term_key,source,document_id,created_at)
            VALUES('tocc_'||lower(hex(randomblob(16))),?1,?2,?3,'reading',?4,?5)")?;
        for term in terms {
            let word = limited(trimmed(&term.headword), 64);
            let reading = limited(trimmed(&term.reading), 64);
            if word.is_empty() || word.contains('\u{1}') || reading.contains('\u{1}') {
                return Err(Error::Invalid);
            }
            let key = format!("{}\u{1}{}", trimmed(&word), trimmed(&reading));
            changed(upsert.execute(params![user, lang, key, word, reading, now])?)?;
            changed(audit.execute(params![user, lang, key, source, now])?)?;
        }
    }
    Ok(
        json!({"documentId":doc,"language":lang,"lessonId":lesson,"skipped":skipped,
        "recorded":if skipped{0}else{terms.len()}}),
    )
}
