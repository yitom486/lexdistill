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

// Only static SQL fragments enter this query. User, language and time are bound.
// Unindexed stores use the original expression. For a NULL key always inspect
// the source, so corrupt records still fail and legacy dates keep their meaning.
pub(super) fn scoped(db: &Connection, missing: MissingDate) -> Result<String, Error> {
    let indexed = db
        .prepare("SELECT 1 FROM pragma_index_list('flashcards') WHERE name=?1 AND partial=0")?
        .exists([NAME])?;
    let raw = match missing {
        MissingDate::Invalid => "julianday(json_extract(fsrs,'$.dueAt'))",
        MissingDate::DueNow => "julianday(coalesce(nullif(json_extract(fsrs,'$.dueAt'),''),?3))",
    };
    let source = if indexed {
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
    let scoped = scoped(db, missing)?;
    let (due, invalid): (u32, bool) = db.query_row(
        &format!(
            "WITH cards AS ({scoped})
             SELECT count(*) FILTER (WHERE due<=julianday(?3)),count(due)<>count(*) FROM cards"
        ),
        params![user, language.code(), now],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if invalid {
        return Err(Error::Invalid);
    }
    Ok(due)
}
