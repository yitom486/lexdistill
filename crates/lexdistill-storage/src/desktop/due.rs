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
pub(super) fn scoped(db: &Connection) -> Result<String, Error> {
    let raw = raw_date(MissingDate::Invalid);
    let source = if indexed(db)? {
        format!("coalesce({KEY},{raw}) AS due FROM flashcards INDEXED BY {NAME}")
    } else {
        format!("{raw} AS due FROM flashcards")
    };
    Ok(format!(
        "SELECT rowid AS rid,id,{source} WHERE user_id=?1 AND language=?2 LIMIT -1 OFFSET 0"
    ))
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
        let scope = format!("flashcards INDEXED BY {NAME} WHERE user_id=?1 AND language=?2");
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
