//! Reader access includes shared courses. Editor snapshots stay owner-only.
use super::{Connection, Error, PrepareError, Row, Snapshot, Value, checked_chapter, json, shelf};
use serde::Deserialize;
use serde_json::value::RawValue;

pub(super) fn lesson(
    tx: &Connection,
    user: &str,
    id: &str,
    node: &str,
) -> Result<Value, PrepareError> {
    if id.trim().is_empty() || node.trim().is_empty() {
        return Err(Error::Invalid.into());
    }
    let mut stmt = shelf::visible(tx, true)?;
    let mut rows = stmt.query([user, id])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let Snapshot { mut book, counts } = if let Some(raw) = legacy(row)? {
        let ast = selected_ast(raw, node)?;
        Snapshot {
            book: json!({"id":id,"kind":"legacy","ast":ast}),
            counts: Value::Null,
        }
    } else {
        checked_chapter(tx, row, node)?
    };
    shelf::attach_access(tx, user, row, &mut book)?;
    Ok(json!({"document":book,"nodeId":node,"counts":counts}))
}

// The visibility query returns ast_json only when there is no manifest.
fn legacy<'a>(row: &'a Row<'_>) -> Result<Option<&'a str>, PrepareError> {
    row.get_ref(5)?
        .as_str_or_null()
        .map_err(|_| Error::Invalid.into())
}

#[derive(Deserialize)]
struct Source<'a> {
    #[serde(borrow)]
    lessons: Vec<&'a RawValue>,
    #[serde(flatten)]
    metadata: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
struct LessonId {
    id: String,
}

// Both formats have one JSON array. Check all IDs for ambiguity, decoding only
// the requested body. Nested data in other chapters stays borrowed.
pub(super) fn selected(lessons: Vec<&RawValue>, node: &str) -> Result<Value, Error> {
    let mut selected = None;
    for lesson in lessons {
        let key: LessonId = serde_json::from_str(lesson.get()).map_err(|_| Error::Invalid)?;
        if key.id == node && selected.replace(lesson).is_some() {
            return Err(Error::Invalid);
        }
    }
    let body: Value =
        serde_json::from_str(selected.ok_or(Error::NotFound)?.get()).map_err(|_| Error::Invalid)?;
    Ok(body)
}

// The old format has a single JSON column. Borrow raw lesson slices and
// materialize only the requested one. The shelf already carries the hierarchy.
pub(super) fn selected_ast(raw: &str, node: &str) -> Result<Value, Error> {
    let Source {
        lessons,
        mut metadata,
    } = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    let body = selected(lessons, node)?;
    metadata.retain(|key, _| {
        matches!(
            key.as_str(),
            "id" | "language"
                | "title"
                | "shortTitle"
                | "level"
                | "publisher"
                | "description"
                | "sourceFingerprint"
                | "outlineConfirmed"
                | "totalLessons"
        )
    });
    metadata.insert("lessons".into(), Value::Array(vec![body]));
    Ok(Value::Object(metadata))
}

pub(super) fn stats(tx: &Connection, user: &str, id: &str) -> Result<Value, PrepareError> {
    if id.trim().is_empty() {
        return Err(Error::Invalid.into());
    }
    let mut stmt = shelf::visible(tx, true)?;
    let mut rows = stmt.query([user, id])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let items = if let Some(raw) = legacy(row)? {
        shelf::legacy_stats(raw)?
    } else {
        counts(tx, id)?
    };
    Ok(json!({"documentId":id,"owned":row.get::<_,bool>(6)?,"items":items}))
}

// Keep text, exercise payloads and dictionary entries out of the directory.
// Aggregate each table independently to avoid multiplying counts across joins.
fn counts(tx: &Connection, id: &str) -> Result<Vec<Value>, Error> {
    let mut query = tx.prepare_cached(
        "SELECT chapter_id, sum(words), sum(points), sum(articles), sum(sentences), sum(exercises), sum(material)
         FROM (
            SELECT v.chapter_id, count(*) AS words, 0 AS points, 0 AS articles, 0 AS sentences, 0 AS exercises, 0 AS material
            FROM textbook_vocabulary v JOIN global_vocabulary g ON g.id=v.vocabulary_id
            JOIN documents d ON d.id=v.document_id AND g.user_id=d.user_id AND g.language=d.language
            WHERE v.document_id=?1 GROUP BY v.chapter_id
            UNION ALL SELECT chapter_id,0,count(*),0,0,0,0 FROM textbook_knowledge WHERE document_id=?1 GROUP BY chapter_id
            UNION ALL SELECT chapter_id,0,0,count(*),0,0,0 FROM textbook_articles WHERE document_id=?1 GROUP BY chapter_id
            UNION ALL SELECT chapter_id,0,0,0,count(*),0,0 FROM textbook_sentences WHERE document_id=?1 GROUP BY chapter_id
            UNION ALL SELECT chapter_id,0,0,0,0,count(*),0 FROM textbook_exercise_items WHERE document_id=?1 GROUP BY chapter_id
            UNION ALL SELECT chapter_id,0,0,0,0,0,1 FROM textbook_materials WHERE document_id=?1 AND octet_length(text)>0
         ) GROUP BY chapter_id"
    )?;
    let rows = query.query_map([id], |r| Ok(json!({"chapterId":r.get::<_,String>(0)?,
        "vocabulary":r.get::<_,i64>(1)?,"grammar":r.get::<_,i64>(2)?,"articles":r.get::<_,i64>(3)?,
        "sentences":r.get::<_,i64>(4)?,"exercises":r.get::<_,i64>(5)?,"material":r.get::<_,bool>(6)?})))?;
    Ok(rows.collect::<Result<_, _>>()?)
}
