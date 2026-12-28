//! Narrow projections for learning.library on the private Gateway pipe.
use super::{Connection, Error, Value, details, json};
use rusqlite::{OptionalExtension, params};

const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub(super) fn page(limit: i64, offset: i64) -> Result<(), Error> {
    // Ten visible results and at most one lookahead.
    if !(1..=11).contains(&limit) || !(0..=MAX_SAFE_INTEGER).contains(&offset) {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(super) fn catalog(
    db: &Connection,
    user: &str,
    language: Option<&str>,
    source: Option<&str>,
    document: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, Error> {
    page(limit, offset)?;
    let mut stmt = db.prepare(
        "SELECT id,title,language,source_kind,updated_at FROM documents
        WHERE (user_id=?1 OR source_kind='curriculum_textbook') AND (?2 IS NULL OR language=?2)
          AND (?3 IS NULL OR source_kind=?3) AND (?4 IS NULL OR id=?4)
        ORDER BY updated_at DESC,id LIMIT ?5 OFFSET ?6",
    )?;
    let rows=stmt.query_map(params![user,language,source,document,limit,offset],|r|
        Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"language":r.get::<_,String>(2)?,
                  "sourceKind":r.get::<_,String>(3)?,"updatedAt":r.get::<_,String>(4)?})))?;
    let docs = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"documents":docs,"offset":offset,"limit":limit}))
}

const VISIBLE: &str =
    "FROM documents WHERE id=?1 AND (user_id=?2 OR source_kind='curriculum_textbook')
    AND (?3 IS NULL OR language=?3)";

pub(super) fn slice(
    db: &Connection,
    user: &str,
    id: &str,
    language: Option<&str>,
    start: i64,
    end: i64,
) -> Result<Value, Error> {
    if start < 0 || end <= start || end > MAX_SAFE_INTEGER || end - start > 2000 {
        return Err(Error::Invalid);
    }
    let mut stmt = db.prepare(&format!("SELECT language,content {VISIBLE}"))?;
    let mut rows = stmt.query(params![id, user, language])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let text = row.get_ref(1)?.as_str().map_err(|_| Error::Invalid)?;
    // JavaScript slice indexes UTF-16 code units and can split a surrogate pair.
    let units: Vec<_> = text
        .encode_utf16()
        .skip(usize::try_from(start).map_err(|_| Error::Invalid)?)
        .take((end - start) as usize)
        .collect();
    Ok(
        json!({"documentId":id,"language":row.get::<_,String>(0)?,"start":start,"end":end,"units":units}),
    )
}

pub(super) fn annotations(
    db: &Connection,
    user: &str,
    id: &str,
    language: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, Error> {
    page(limit, offset)?;
    let lang: String = db
        .query_row(
            &format!("SELECT language {VISIBLE}"),
            params![id, user, language],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    let notes = details::notes(db, user, id, limit, offset)?;
    Ok(json!({"documentId":id,"language":lang,"offset":offset,"limit":limit,"annotations":notes}))
}
