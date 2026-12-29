mod common;
use common::{NOW, OWNER, store};
use lexdistill_storage::{
    desktop::{
        Error,
        cards::{Language, PageRequest, count_due},
        catalog::{Catalog, PrepareError},
        progress::StudyRequest,
    },
    snapshot,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::Path;

const NAME: &str = "idx_flashcards_review_due_v1";
fn indexed(db: &Connection) -> bool {
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?1")
        .unwrap()
        .exists([NAME])
        .unwrap()
}
fn remove(db: &Connection) {
    db.execute_batch("DROP INDEX IF EXISTS idx_flashcards_review_due_v1")
        .unwrap();
}
fn req() -> PageRequest {
    PageRequest {
        language: Language::En,
        due_only: true,
        limit: 1,
        offset: 0,
    }
}
fn first(c: &Catalog, p: &Path) -> Value {
    json!(c.review_page(p, OWNER, req(), NOW).unwrap())
}
fn rating(page: &Value) -> lexdistill_storage::desktop::Review {
    let card = &page["cards"][0];
    serde_json::from_value(json!({"userId":OWNER,"cardId":card["id"],"expectedReps":card["fsrs"]["reps"],"expectedDueAt":card["fsrs"]["dueAt"],"rating":"GOOD"})).unwrap()
}

#[test]
fn new_store_preserves_queries_snapshots_and_removal() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("new.db");
    let c = store(&p);
    let db = Connection::open(&p).unwrap();
    assert!(indexed(&db));
    let page = first(&c, &p);
    let input = rating(&page);
    c.review_grade(&p, OWNER, &input, NOW + 1).unwrap();
    let updated = first(&c, &p);
    assert_eq!(
        updated["dueCount"].as_u64().unwrap() + 1,
        page["dueCount"].as_u64().unwrap()
    );
    let b = dir.path().join("backup.db");
    let r = dir.path().join("restored.db");
    snapshot::backup(&p, &b).unwrap();
    snapshot::restore_to_new(&b, &r).unwrap();
    let copy = Connection::open(&r).unwrap();
    assert!(indexed(&copy));
    assert_eq!(first(&c, &r), updated);
    remove(&copy);
    assert!(!indexed(&copy));
    assert_eq!(first(&c, &r), updated);
    assert!(indexed(&db));
    assert_eq!(
        copy.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn legacy_read_and_failed_writes_leave_the_schema_alone() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("old.db");
    let c = store(&p);
    let db = Connection::open(&p).unwrap();
    remove(&db);
    let page = first(&c, &p);
    assert!(!indexed(&db));
    let mut input = rating(&page);
    input.expected_reps += 1;
    assert!(matches!(
        c.review_grade(&p, OWNER, &input, NOW),
        Err(PrepareError::Storage(Error::Stale))
    ));
    assert!(!indexed(&db));
    assert_eq!(first(&c, &p), page);
    input.expected_reps -= 1;
    c.review_grade(&p, OWNER, &input, NOW).unwrap();
    assert!(indexed(&db));
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |row| row
            .get::<_, u32>(0))
            .unwrap(),
        1
    );
}

#[test]
fn malformed_schedules_do_not_block_indexing_or_disappear() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("legacy.db");
    let c = store(&p);
    let db = Connection::open(&p).unwrap();
    remove(&db);
    let expected = first(&c, &p);
    for (i, raw) in ["{", r#"{"dueAt":"now"}"#, r#"{"dueAt":"bad"}"#, "{}"]
        .iter()
        .enumerate()
    {
        db.execute(
            "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
            VALUES (?1,'other','en','VOCABULARY','test','test','[]',?2,'[]')",
            rusqlite::params![format!("old-{i}"), raw],
        )
        .unwrap();
    }
    let batch = serde_json::from_value(json!([{
        "id":"extra","type":"VOCABULARY","front":"new","back":"新","tags":[],"examples":[]
    }]))
    .unwrap();
    c.add_cards(&p, OWNER, Language::Ja, batch, NOW).unwrap();
    assert!(indexed(&db));
    assert_eq!(first(&c, &p), expected);
    assert!(c.review_page(&p, "other", req(), NOW).is_err());
    assert!(count_due(&p, "other", Language::En, NOW).is_err());
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    db.execute(
        "UPDATE flashcards SET fsrs='{' WHERE user_id=?1 AND language='en'",
        [OWNER],
    )
    .unwrap();
    assert!(c.review_page(&p, OWNER, req(), NOW).is_err());
    let analysis = || {
        c.study_request(
            &p,
            OWNER,
            StudyRequest::StudyAnalysis {
                user_id: OWNER.into(),
                language: Some(Language::En),
            },
            NOW,
        )
    };
    assert!(analysis().is_err());
    db.execute(
        "UPDATE flashcards SET fsrs='{}' WHERE user_id=?1 AND language='en'",
        [OWNER],
    )
    .unwrap();
    assert!(c.review_page(&p, OWNER, req(), NOW).is_err());
    assert_eq!(analysis().unwrap()["dueCardsCount"], expected["total"]);
}

#[test]
fn legacy_dates_use_the_same_clock_and_sort_order_with_and_without_the_index() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("before.db");
    store(&p);
    let db = Connection::open(&p).unwrap();
    assert!(indexed(&db));
    // Calendar strings with an offset, JSON5 and text-only times all parse in SQLite.
    // Only the first case uses the index directly.
    for (id, raw) in [
        ("offset", r#"{"dueAt":"2026-12-26T17:00:00.001+01:00"}"#),
        ("json5", "{dueAt:'2026-12-26T16:00:00.000Z'}"),
        ("time", "{\"dueAt\":\"12:00:00\"}"),
    ] {
        db.execute(
            "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
            VALUES (?1,'other','en','VOCABULARY','test','test','[]',?2,'[]')",
            rusqlite::params![id, raw],
        )
        .unwrap();
    }
    let counts =
        || [NOW - 1, NOW, NOW + 1].map(|time| count_due(&p, "other", Language::En, time).unwrap());
    let before = counts();
    assert_eq!(before, [1, 2, 3]);
    remove(&db);
    assert_eq!(counts(), before);
}

#[test]
fn index_install_error_rolls_back_the_whole_grade() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("conflict.db");
    let c = store(&p);
    let db = Connection::open(&p).unwrap();
    remove(&db);
    db.execute_batch("CREATE TABLE idx_flashcards_review_due_v1(unrelated TEXT)")
        .unwrap();
    let before = first(&c, &p);
    let input = rating(&before);
    assert!(c.review_grade(&p, OWNER, &input, NOW).is_err());
    assert_eq!(first(&c, &p), before);
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |r| r
            .get::<_, u32>(0))
            .unwrap(),
        0
    );
}
