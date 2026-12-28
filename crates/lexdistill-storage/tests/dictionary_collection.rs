use lexdistill_storage::desktop::{catalog::Catalog, dictionary_collection::Request};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::process::Command;

fn request(id: &str, language: &str, token: &str) -> Request {
    serde_json::from_value(json!({"entryId":id,"language":language,"requestId":token})).unwrap()
}

fn fixture(dir: &std::path::Path) -> (Catalog, std::path::PathBuf, Vec<Value>) {
    let path = dir.join("local.db");
    let manifest = dir.join("catalog.json");
    let output = dir.join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/dictionary_collection_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let steps: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    (catalog, path, steps)
}

#[test]
#[ignore = "replays dictionary collection against Gateway on a temporary store"]
fn collection_matches_gateway_and_is_retry_safe() {
    let dir = tempfile::tempdir().unwrap();
    let (catalog, path, steps) = fixture(dir.path());
    assert_eq!(steps.len(), 12);
    let db = Connection::open(&path).unwrap();
    let now = 1_800_000_000_000;
    for (i, step) in steps.iter().enumerate() {
        let id = step["id"].as_str().unwrap();
        let user = step["owner"].as_str().unwrap();
        let mut expected = step["card"].clone();
        let language = expected["language"].as_str().unwrap().to_string();
        let collect = || {
            catalog
                .collect_dictionary_entry(
                    &path,
                    user,
                    request(id, &language, &format!("test_{i}")),
                    now,
                )
                .unwrap()
        };
        let result = serde_json::to_value(collect()).unwrap();
        assert_eq!(result["entryId"], id);
        assert_eq!(result["created"], step["created"]);
        let card = &result["card"];
        let card_id = card["id"].as_str().unwrap();
        let replay = serde_json::to_value(collect()).unwrap();
        assert_eq!(replay["created"], false);
        assert_eq!(replay["card"], *card);
        if expected["fsrs"]["state"] == "NEW" {
            expected["id"] = card["id"].clone();
            expected["fsrs"]["dueAt"] = json!("2027-01-15T08:00:00.000Z");
        }
        if id != "book" {
            expected["vocabularyId"] = card["vocabularyId"].clone();
        }
        // JavaScript serializes integral FSRS floats as integers.
        for field in ["difficulty", "stability"] {
            expected["fsrs"][field] = json!(expected["fsrs"][field].as_f64().unwrap());
        }
        assert_eq!(*card, expected, "{id}");
        let term = db.query_row(
            "SELECT term_key,status,exposure_count,lookup_count,read_count FROM encountered_terms
             WHERE user_id=?1 AND flashcard_id=?2 AND language=?3",
            params![user, card_id, language],
            |r| Ok(json!({
                "term_key": r.get::<_, String>(0)?,
                "status": r.get::<_, String>(1)?,
                "exposure_count": r.get::<_, u32>(2)?,
                "lookup_count": r.get::<_, u32>(3)?,
                "read_count": r.get::<_, u32>(4)?
            })),
        ).unwrap();
        assert_eq!(term, step["term"]);
    }
    let counts = || -> (u32, u32, u32, u32) {
        db.query_row(
            "SELECT (SELECT count(*) FROM global_vocabulary), (SELECT count(*) FROM flashcards),
                    (SELECT count(*) FROM encountered_terms),
                    (SELECT count(*) FROM term_occurrences WHERE source='collect')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap()
    };
    let before = counts();
    assert_eq!(before.3, 12);
    let save = |id, lang, token| {
        catalog.collect_dictionary_entry(&path, "student_web_01", request(id, lang, token), now)
    };
    assert!(save("missing", "en", "new").is_err());
    assert!(save("one", "ja", "new").is_err());
    assert!(save("bad", "en", "new").is_err());
    assert!(save("fail", "en", "test_0").is_err());
    db.execute_batch("CREATE TRIGGER blocked BEFORE INSERT ON term_occurrences BEGIN SELECT RAISE(ABORT,'busy'); END;").unwrap();
    assert!(save("fail", "en", "new").is_err());
    assert_eq!(counts(), before);
    db.execute_batch("DROP TRIGGER blocked").unwrap();
    // Two simultaneous deliveries of the same action must produce exactly one
    // card, one encounter, and one positive creation receipt.
    std::thread::scope(|scope| {
        let run = || {
            let response = save("fail", "en", "new").unwrap();
            serde_json::to_value(response).unwrap()
        };
        let first = scope.spawn(run);
        let second = scope.spawn(run);
        let a = first.join().unwrap();
        let b = second.join().unwrap();
        assert_ne!(a["created"], b["created"]);
        assert_eq!(a["card"], b["card"]);
    });
    assert_eq!(counts(), (before.0 + 1, before.1 + 1, before.2 + 1, 13));
    assert_eq!(
        db.query_row(
            "SELECT meaning FROM global_vocabulary WHERE id='v'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "原释义"
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE id IN ('a','b') AND vocabulary_id IS NULL",
            [],
            |row| row.get::<_, u32>(0)
        )
        .unwrap(),
        2
    );
    db.execute(
        "UPDATE encountered_terms SET status='mastered' WHERE flashcard_id='legacy'",
        [],
    )
    .unwrap();
    save("old", "en", "another").unwrap();
    assert_eq!(
        db.query_row(
            "SELECT status FROM encountered_terms WHERE flashcard_id='legacy'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "mastered"
    );
    assert!(
        !db.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

#[test]
#[ignore = "checks Rust study marks through Gateway practice assembly"]
fn only_marked_new_cards_enter_practice() {
    use lexdistill_storage::desktop::{Error, cards::Language, catalog::PrepareError};
    const USER: &str = "student_web_01";
    const NOW: i64 = 1_800_000_000_000;
    let dir = tempfile::tempdir().unwrap();
    let (catalog, path, _) = fixture(dir.path());
    let collect = |entry| {
        let saved = catalog
            .collect_dictionary_entry(&path, USER, request(entry, "en", entry), NOW)
            .unwrap();
        let value = serde_json::to_value(saved).unwrap();
        assert!(value["card"]["studiedAt"].is_null());
        value["card"]["id"].as_str().unwrap().to_string()
    };
    let first = collect("one");
    let second = collect("fail");
    let third = collect("ambiguous");
    let db = Connection::open(&path).unwrap();
    db.execute("INSERT INTO flashcards (id,user_id,language,type,front,back,tags,fsrs)
         SELECT 'bare',user_id,language,type,'unmarked','未学习',tags,fsrs FROM flashcards WHERE id=?1", [&first]).unwrap();
    let practice = |phase: &str| {
        assert!(
            Command::new("bun")
                .arg("tests/studied_reference.ts")
                .arg(&path)
                .arg(phase)
                .status()
                .unwrap()
                .success()
        );
    };
    practice("before");
    let read = || -> (String, Option<String>, i64) {
        db.query_row("SELECT fsrs,studied_at,(SELECT count(*) FROM term_occurrences) FROM flashcards WHERE id=?1",
         [&first], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap()
    };
    let before = read();
    for (user, lang, id) in [
        ("other", Language::En, first.as_str()),
        (USER, Language::Ja, &first),
        (USER, Language::En, "missing"),
    ] {
        assert!(matches!(
            catalog.mark_card_studied(&path, user, lang, id, NOW),
            Err(PrepareError::Storage(Error::NotFound))
        ));
    }
    let mark = |id: &str, time| catalog.mark_card_studied(&path, USER, Language::En, id, time);
    db.execute_batch("CREATE TRIGGER blocked AFTER UPDATE OF studied_at ON flashcards BEGIN SELECT RAISE(ABORT,'busy'); END;").unwrap();
    assert!(mark(&first, NOW).is_err());
    assert_eq!(read(), before);
    db.execute_batch("DROP TRIGGER blocked").unwrap();
    let saved = serde_json::to_value(mark(&first, NOW).unwrap()).unwrap();
    let stamp = "2027-01-15T08:00:00.000Z";
    assert_eq!(
        saved,
        json!({"userId":USER,"language":"en","cardId":first,"studiedAt":stamp})
    );
    db.execute_batch("CREATE TRIGGER locked BEFORE UPDATE ON flashcards BEGIN SELECT RAISE(ABORT,'unexpected update'); END;").unwrap();
    assert_eq!(
        serde_json::to_value(mark(&first, NOW + 1).unwrap()).unwrap(),
        saved
    );
    assert_eq!(read(), (before.0, Some(stamp.into()), before.2));
    db.execute_batch("DROP TRIGGER locked").unwrap();
    std::thread::scope(|scope| {
        let a = scope.spawn(|| mark(&second, NOW).unwrap());
        let b = scope.spawn(|| mark(&second, NOW + 1).unwrap());
        assert_eq!(
            serde_json::to_value(a.join().unwrap()).unwrap(),
            serde_json::to_value(b.join().unwrap()).unwrap()
        );
    });
    mark(&third, NOW).unwrap();
    practice("after");
    db.execute(
        "UPDATE flashcards SET studied_at='invalid' WHERE id=?1",
        [&first],
    )
    .unwrap();
    assert!(mark(&first, NOW).is_err());
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(mark("bare", NOW), Err(PrepareError::Version)));
}
