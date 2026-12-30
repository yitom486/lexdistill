//! Optional, rebuildable projection. No migration version or schedule is changed.
use super::{Error, cards::Language};
use rusqlite::{Connection, Transaction, params};

const NAME: &str = "idx_flashcards_review_due_v1";
// SQLite prohibits dynamic time values such as 'now' in an index. CASE is
// lazy, so malformed JSON and non-calendar legacy values yield a NULL key.
const KEY: &str = "CASE WHEN json_valid(fsrs) THEN
    CASE WHEN json_extract(fsrs,'$.dueAt') GLOB '????-??-??*'
         THEN julianday(json_extract(fsrs,'$.dueAt')) END END";

pub(super) fn install(tx: &Transaction<'_>) -> Result<(), Error> {
    tx.execute(
        &format!("CREATE INDEX IF NOT EXISTS {NAME} ON flashcards(user_id,language,{KEY},id)"),
        [],
    )?;
    Ok(())
}

pub(super) enum MissingDate {
    Invalid,
    DueNow,
}

fn indexed(db: &Connection) -> rusqlite::Result<bool> {
    db.prepare("SELECT 1 FROM pragma_index_list('flashcards') WHERE name=?1 AND partial=0")?
        .exists([NAME])
}

fn raw_date(missing: MissingDate) -> &'static str {
    match missing {
        MissingDate::Invalid => "julianday(json_extract(fsrs,'$.dueAt'))",
        MissingDate::DueNow => "julianday(coalesce(nullif(json_extract(fsrs,'$.dueAt'),''),?3))",
    }
}

// For a NULL key, inspect the source so corrupt records still fail and legacy
// dates keep their meaning. Only static SQL fragments enter the query.
fn projection(indexed: bool) -> String {
    let raw = raw_date(MissingDate::Invalid);
    let source = if indexed {
        format!("coalesce({KEY},{raw}) AS due FROM flashcards INDEXED BY {NAME}")
    } else {
        format!("{raw} AS due FROM flashcards")
    };
    format!("SELECT rowid AS rid,id,{source} WHERE user_id=?1 AND language=?2 LIMIT -1 OFFSET 0")
}

fn indexed_scope() -> String {
    format!("flashcards INDEXED BY {NAME} WHERE user_id=?1 AND language=?2")
}

// Both the review screen and paginated lists use the same snapshot. With
// complete index keys, count the deck via the small user/language index,
// aggregate only due IDs, and seek to the first future date. A page can then
// select its keys directly from the index without materializing the deck.
pub(super) fn page_summary(
    tx: &Transaction<'_>,
    user: &str,
    language: Language,
    first: bool,
) -> Result<String, Error> {
    let indexed = indexed(tx)?;
    let scope = indexed_scope();
    if indexed
        && !tx
            .prepare(&format!("SELECT 1 FROM {scope} AND {KEY} IS NULL"))?
            .exists(params![user, language.code()])?
    {
        // The first card is ordered by ID, not by its deadline.
        let pick = if first { ", min(id) AS first_id" } else { "" };
        return Ok(format!(
            "WITH scoped AS (SELECT rowid AS rid,id,{KEY} AS due FROM {scope}),
             summary AS (
                SELECT (SELECT count(*) FROM flashcards WHERE user_id=?1 AND language=?2) AS total,
                       count(*) AS due_count,
                       EXISTS(SELECT 1 FROM flashcards WHERE id IS NULL AND user_id=?1 AND language=?2) AS invalid,
                       (SELECT CAST(round(({KEY}-2440587.5)*86400000) AS INTEGER)
                        FROM {scope} AND {KEY}>julianday(?3) ORDER BY {KEY} LIMIT 1) AS next_ms
                       {pick}
                FROM {scope} AND {KEY}<=julianday(?3)
             )"
        ));
    }

    // Parse legacy schedules once. Only full pages need to reuse the result.
    let scoped = projection(indexed);
    let (reuse, pick) = if first {
        (
            "",
            ", min(id) FILTER (WHERE due<=julianday(?3)) AS first_id",
        )
    } else {
        ("MATERIALIZED", "")
    };
    Ok(format!("WITH scoped AS {reuse} ({scoped}), summary AS (
        SELECT count(*) AS total, count(*) FILTER (WHERE due<=julianday(?3)) AS due_count,
               count(due)<>count(*) OR count(id)<>count(*) AS invalid,
               CAST(round((min(due) FILTER (WHERE due>julianday(?3))-2440587.5)*86400000) AS INTEGER) AS next_ms
               {pick}
        FROM scoped
    )"))
}

pub(super) fn count(
    db: &Connection,
    user: &str,
    language: Language,
    now: &str,
    missing: MissingDate,
) -> Result<u32, Error> {
    let raw = raw_date(missing);
    // Two disjoint index ranges in one snapshot. Future dates are never read.
    // Only NULL keys need the original date parser and its validity check.
    let (known, source) = if indexed(db)? {
        let scope = indexed_scope();
        (
            format!("(SELECT count(*) FROM {scope} AND {KEY}<=julianday(?3))"),
            format!("{scope} AND {KEY} IS NULL"),
        )
    } else {
        (
            "0".to_owned(),
            "flashcards WHERE user_id=?1 AND language=?2".to_owned(),
        )
    };
    let (due, invalid): (u32, bool) = db.query_row(
        &format!(
            "WITH cards AS (SELECT {raw} AS due FROM {source} LIMIT -1 OFFSET 0)
             SELECT {known}+count(*) FILTER (WHERE due<=julianday(?3)),count(due)<>count(*) FROM cards"
        ),
        params![user, language.code(), now],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if invalid {
        return Err(Error::Invalid);
    }
    Ok(due)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn count_skips_future_index_entries_but_checks_legacy_dates() {
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db.transaction().unwrap();
        tx.execute_batch(
            "CREATE TABLE flashcards(id INTEGER PRIMARY KEY, user_id TEXT, language TEXT, fsrs TEXT);
             WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<5000)
             INSERT INTO flashcards SELECT n,'u','en',json_object('dueAt','2030-01-01') FROM ids;
             INSERT INTO flashcards VALUES (5001,'u','en',json_object('dueAt','2026-01-01')),
                                           (5002,'u','en',json_object('dueAt','12:00:00'));"
        ).unwrap();
        install(&tx).unwrap();
        tx.commit().unwrap();
        // A full scan of the 5000 future cards exceeds this SQLite VM budget.
        db.progress_handler(10_000, Some(|| true)).unwrap();
        let read = |mode| count(&db, "u", Language::En, "2026-01-01", mode);
        assert_eq!(read(MissingDate::Invalid).unwrap(), 2);
        db.execute("INSERT INTO flashcards VALUES (5003,'u','en','{}')", [])
            .unwrap();
        assert_eq!(read(MissingDate::DueNow).unwrap(), 3);
        assert!(matches!(read(MissingDate::Invalid), Err(Error::Invalid)));
    }
}
