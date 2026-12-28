use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;

#[test]
#[ignore = "checks coach cards and drafts against an isolated Gateway store"]
fn coach_cards() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    catalog.ensure_store(&path, USER, NOW).unwrap();
    let db = Connection::open(&path).unwrap();
    let request = |q: Value| json!({"operation":"studyCards","userId":USER,"query":q});
    let study =
        |input| catalog.study_request(&path, USER, serde_json::from_value(input).unwrap(), NOW);
    let call = |q: Value| study(request(q));
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    let due = json!({"action":"list","dueOnly":true,"limit":1});
    let english = call(due.clone()).unwrap();
    assert_eq!(english["language"], "en");
    assert_eq!(english["cards"].as_array().unwrap().len(), 1);
    let mark = json!({"action":"studied","cardId":english["cards"][0]["id"]});
    let saved = call(mark.clone()).unwrap();
    assert_eq!(saved["receipt"]["cardId"], english["cards"][0]["id"]);
    assert_eq!(saved, call(mark).unwrap());
    let mut foreign = request(due.clone());
    foreign["userId"] = json!("other");
    assert!(study(foreign).is_err());
    assert!(call(json!({"action":"list","dueOnly":true,"limit":501})).is_err());
    db.execute_batch("UPDATE flashcards SET fsrs=json_set(fsrs,'$.dueAt','2099-01-01T00:00:00.000Z') WHERE language='en';").unwrap();
    assert_eq!(call(due.clone()).unwrap()["cards"], json!([]));
    db.execute("DELETE FROM flashcards WHERE language='en'", [])
        .unwrap();
    assert_eq!(
        call(json!({"action":"count","language":"en"})).unwrap()["total"],
        0
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM flashcards WHERE language='en'"),
        0
    );
    let seeded = call(due).unwrap();
    assert_eq!(seeded["cards"][0]["id"], english["cards"][0]["id"]);
    let render =
        json!({"action":"preview","request":{"entry":{"headword":"<a>","meanings":["a"]}}});
    assert_eq!(
        call(render).unwrap()["preview"]["format"]["id"],
        "study-basic"
    );
    let prop = json!({"language":"ja","headword":"駅","meanings":["车站"],"source":"agent","selectionContextId":"s"});
    let propose = |drafts: Value| call(json!({"action":"propose","drafts":drafts}));
    let sentence = json!({"language":"ja","headword":"駅です。","kind":"sentence","meanings":["是车站"],"source":"agent"});
    db.execute_batch("INSERT INTO selection_contexts(id,user_id,language,surface,normalized_text,created_at) VALUES('s','other','ja','駅','駅','now');").unwrap();
    for update in [
        "SELECT 1",
        "UPDATE selection_contexts SET user_id='student_web_01',document_id='missing'",
        "UPDATE selection_contexts SET document_id=NULL,language='ko'",
    ] {
        db.execute_batch(update).unwrap();
        assert!(propose(json!([sentence, prop])).is_err());
        assert_eq!(count("SELECT COUNT(*) FROM card_drafts"), 0);
    }
    db.execute("UPDATE selection_contexts SET language='ja'", [])
        .unwrap();
    let created = propose(json!([sentence, prop, prop])).unwrap();
    let drafts = created["drafts"].as_array().unwrap();
    assert_eq!(drafts.len(), 2);
    assert_eq!(drafts[1]["selectionContextId"], "s");
    assert_eq!(drafts[0]["cardType"], "SENTENCE");
    let list = |status: &str| {
        call(json!({"action":"drafts","language":"ja","status":status,"limit":1})).unwrap()
    };
    assert_eq!(list("pending")["drafts"], json!([drafts[1]]));
    let change = |i: usize, change: Value| {
        call(json!({"action":"change","draftId":drafts[i]["id"],"change":change}))
    };
    let edit = json!({"action":"edit","patch":{"meanings":["车站！"]}});
    assert_eq!(
        change(1, edit).unwrap()["draft"]["editedFields"],
        json!(["meanings"])
    );
    assert_eq!(propose(json!([prop])).unwrap()["drafts"], json!([]));
    let accept = json!({"action":"accept"});
    db.execute_batch("CREATE TRIGGER no_approval BEFORE UPDATE ON card_drafts BEGIN SELECT RAISE(ABORT,'blocked'); END").unwrap();
    assert!(change(1, accept.clone()).is_err());
    assert_eq!(
        count("SELECT count(*) FROM flashcards WHERE front='駅' AND back='车站！'"),
        0
    );
    db.execute_batch("DROP TRIGGER no_approval;").unwrap();
    let accepted = change(1, accept.clone()).unwrap();
    assert!(change(1, accept).is_err());
    assert_eq!(list("accepted")["drafts"][0], accepted["draft"]);
    let card = call(json!({"action":"get","cardId":accepted["draft"]["flashcardId"]})).unwrap();
    assert_eq!(card["card"]["back"], "车站！");
    let dismissed = change(0, json!({"action":"dismiss"})).unwrap();
    assert_eq!(list("dismissed")["drafts"][0], dismissed["draft"]);
    assert_eq!(list("pending")["drafts"], json!([]));
}
