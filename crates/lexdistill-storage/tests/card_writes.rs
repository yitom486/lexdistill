mod common;
use common::{NOW, OWNER, store};
use lexdistill_storage::desktop::{
    Error,
    cards::{Language, get},
    catalog::PrepareError,
    progress::StudyRequest,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::tempdir;

#[test]
fn batch_retries_keep_schedules_and_reject_partial_writes() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("batch.db");
    let catalog = store(&path);
    let card = |id: &str, word: &str| {
        json!({
            "id":id, "type":"VOCABULARY", "front":word, "back":"说明",
            "tags":["词汇"], "examples":[{"text":"sample"}]
        })
    };
    let add = |cards: Vec<Value>, ms| {
        catalog.add_cards(
            &path,
            OWNER,
            Language::En,
            serde_json::from_value(Value::Array(cards)).unwrap(),
            ms,
        )
    };
    let a = card("batch-a", "first");
    let b = card("batch-b", "second");
    let receipt = add(vec![a.clone(), b.clone()], NOW).unwrap();
    assert_eq!(json!(receipt)["ids"], json!(["batch-a", "batch-b"]));
    let read = |id| json!(get(&path, OWNER, id).unwrap());
    let old = read("batch-a");
    add(vec![card("batch-a", "updated"), b.clone()], NOW + 999).unwrap();
    let updated = read("batch-a");
    assert_eq!(updated["fsrs"], old["fsrs"]);
    assert_eq!(updated["front"], "updated");
    assert_eq!(read("batch-b")["front"], "second");
    let mut invalid = b;
    invalid["vocabularyId"] = json!("missing-word");
    assert!(add(vec![a, card("batch-c", "new"), invalid], NOW).is_err());
    assert_eq!(read("batch-a"), updated);
    assert!(matches!(get(&path, OWNER, "batch-c"), Err(Error::NotFound)));
}

#[test]
fn coach_and_desktop_share_study_time_without_crossing_scopes() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("study.db");
    let catalog = store(&path);
    let db = Connection::open(&path).unwrap();
    let id: String = db
        .query_row(
            "SELECT id FROM flashcards WHERE language='ja' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mark = |user: &str, ms| {
        let request: StudyRequest = serde_json::from_value(json!({
            "operation":"studyCards", "userId":user,
            "query":{"action":"studied","cardId":id}
        }))
        .unwrap();
        catalog.study_request(&path, user, request, ms)
    };
    assert!(matches!(
        mark("other", NOW),
        Err(PrepareError::Storage(Error::NotFound))
    ));
    assert!(matches!(
        catalog.mark_card_studied(&path, OWNER, Language::En, &id, NOW),
        Err(PrepareError::Storage(Error::NotFound))
    ));
    let first = mark(OWNER, NOW + 100).unwrap();
    assert_eq!(first["receipt"]["language"], "ja");
    let desktop = catalog
        .mark_card_studied(&path, OWNER, Language::Ja, &id, NOW + 1000)
        .unwrap();
    assert_eq!(first["receipt"], json!(desktop));
    assert_eq!(first, mark(OWNER, NOW + 2000).unwrap());
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |r| r
            .get::<_, u32>(0))
            .unwrap(),
        0
    );
}
