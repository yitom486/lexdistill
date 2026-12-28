use lexdistill_storage::desktop::{
    card_drafts::Change,
    catalog::{Catalog, PrepareError},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::process::Command;

const OWNER: &str = "student_web_01";
const NOW: i64 = 1_800_000_000_000;
fn request(d: &Value, action: &str, patch: &Value) -> Change {
    serde_json::from_value(json!({"draftId":d["id"],"language":d["language"],"expectedUpdatedAt":d["updatedAt"],"action":action,"patch":patch})).unwrap()
}

#[test]
#[ignore = "compares edits, proposals, acceptance and dismissal with Gateway"]
fn draft_actions_preserve_data_and_roll_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.db");
    let manifest = dir.path().join("catalog.json");
    let output = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let propose = |ps: Value| {
        catalog.propose_card_drafts(&path, OWNER, serde_json::from_value(ps).unwrap(), NOW)
    };
    assert!(propose(json!([])).is_err());
    assert!(!path.exists());
    assert!(
        Command::new("bun")
            .arg("tests/draft_actions_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let data: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let mut drafts = data["initial"].as_array().unwrap().clone();
    let db = Connection::open(&path).unwrap();
    let change = |d: &Value, action: &str, patch: &Value| {
        catalog.change_card_draft(&path, OWNER, request(d, action, patch), NOW)
    };
    let null = Value::Null;
    assert!(propose(data["proposals"].clone()).unwrap().is_empty());
    assert!(change(&drafts[0], "edit", &json!({"headword":"tree"})).is_err());
    assert!(change(&drafts[0], "edit", &json!({"meanings":[" "]})).is_err());
    assert!(
        catalog
            .change_card_draft(&path, "other", request(&drafts[0], "dismiss", &null), NOW)
            .is_err()
    );
    let mut wrong = drafts[0].clone();
    wrong["language"] = json!("ja");
    assert!(change(&wrong, "accept", &null).is_err());
    assert_eq!(data["steps"].as_array().unwrap().len(), 8);
    for step in data["steps"].as_array().unwrap() {
        let index = step["index"].as_u64().unwrap() as usize;
        let previous = &drafts[index];
        let action = step["action"].as_str().unwrap();
        let actual =
            serde_json::to_value(change(previous, action, &step["patch"]).unwrap()).unwrap();
        assert!(change(previous, action, &step["patch"]).is_err());
        let mut expected = step["expected"].clone();
        assert_ne!(actual["updatedAt"], previous["updatedAt"]);
        expected["updatedAt"] = actual["updatedAt"].clone();
        if action == "accept" {
            let id = actual["flashcardId"].as_str().unwrap();
            if index == 1 {
                assert_eq!(id, "legacy");
            }
            expected["flashcardId"] = json!(id);
            let card=db.query_row("SELECT language,type,front,back,phonetic,part_of_speech,tags,vocabulary_id IS NOT NULL,
                studied_at IS NOT NULL,json_extract(fsrs,'$.reps') FROM flashcards WHERE id=?1",[id],|r|Ok(json!({
                "language":r.get::<_,String>(0)?,"type":r.get::<_,String>(1)?,"front":r.get::<_,String>(2)?,
                "back":r.get::<_,String>(3)?,"phonetic":r.get::<_,Option<String>>(4)?,"part_of_speech":r.get::<_,Option<String>>(5)?,
                "tags":r.get::<_,String>(6)?,"linked":r.get::<_,i32>(7)?,"studied":r.get::<_,i32>(8)?,"reps":r.get::<_,i32>(9)?
            }))).unwrap();
            assert_eq!(card, step["card"]);
            let term=db.query_row("SELECT t.term_key,status,exposure_count,read_count,o.source FROM encountered_terms t
                JOIN term_occurrences o USING(user_id,language,term_key) WHERE t.flashcard_id=?1",[id],|r|Ok(json!({
                "term_key":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?,"exposure_count":r.get::<_,i32>(2)?,
                "read_count":r.get::<_,i32>(3)?,"source":r.get::<_,String>(4)?
            }))).optional().unwrap();
            assert_eq!(json!(term), step["term"]);
        }
        assert_eq!(actual, expected);
        drafts[index] = actual;
    }
    let proposal = &data["proposals"][0];
    let created = serde_json::to_value(propose(json!([proposal, proposal])).unwrap()).unwrap();
    let mut expected = data["initial"][0].clone();
    for field in ["id", "createdAt", "updatedAt"] {
        expected[field] = created[0][field].clone();
    }
    assert_eq!(created, json!([expected]));
    assert!(propose(json!([proposal])).unwrap().is_empty());
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    assert!(propose(json!([data["proposals"][3],{"language":"ko","headword":"꽃","source":"import","meanings":[]}])).is_err());
    assert_eq!(version(), before);
    for table in ["card_drafts", "term_occurrences"] {
        let operation = if table == "card_drafts" {
            "UPDATE"
        } else {
            "INSERT"
        };
        db.execute_batch(&format!("CREATE TRIGGER fail AFTER {operation} ON {table} BEGIN SELECT RAISE(ABORT,'rollback'); END;")).unwrap();
        let before = version();
        assert!(change(&drafts[5], "accept", &null).is_err());
        assert_eq!(version(), before);
        db.execute_batch("DROP TRIGGER fail").unwrap();
    }
    let created = json!(propose(data["proposals"].clone()).unwrap());
    let mut expected = vec![];
    for index in [1, 2, 3, 7] {
        let mut draft = data["initial"][index].clone();
        for field in ["id", "createdAt", "updatedAt"] {
            draft[field] = created[expected.len()][field].clone();
        }
        expected.push(draft);
    }
    assert_eq!(created, json!(expected));
    db.execute_batch(
        "CREATE TRIGGER skip_study BEFORE UPDATE OF studied_at ON flashcards
        WHEN OLD.studied_at IS NULL BEGIN SELECT RAISE(IGNORE); END;",
    )
    .unwrap();
    let before = version();
    assert!(change(&drafts[5], "accept", &null).is_err());
    assert_eq!(version(), before);
    db.execute_batch("DROP TRIGGER skip_study").unwrap();
    std::thread::scope(|s| {
        let run = || change(&drafts[5], "accept", &Value::Null).is_ok();
        let a = s.spawn(run);
        let b = s.spawn(run);
        assert_ne!(a.join().unwrap(), b.join().unwrap());
    });
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM term_occurrences WHERE term_key LIKE 'apple%'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        1
    );
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(
        change(&drafts[6], "dismiss", &null),
        Err(PrepareError::Version)
    ));
    assert!(matches!(
        propose(json!([proposal])),
        Err(PrepareError::Version)
    ));
}
