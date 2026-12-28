use lexdistill_storage::desktop::{batch::Content, cards::Language, catalog::Catalog, encounters};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

const USER: &str = "student_web_01";

#[test]
#[ignore = "compares card batches, history backfill and pitch with the Gateway"]
fn batch_dictionary_contract() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("study.db");
    let manifest = tmp.path().join("catalog.json");
    let expected = tmp.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let add = |user, lang, items: Value| {
        catalog.add_cards(
            &path,
            user,
            lang,
            serde_json::from_value(items).unwrap(),
            1_800_000_000_000,
        )
    };
    assert!(add(USER, Language::Ja, json!([])).is_err());
    assert!(!path.exists());
    assert!(
        Command::new("bun")
            .arg("tests/batch_dictionary_reference.ts")
            .arg(&path)
            .arg(&expected)
            .status()
            .unwrap()
            .success()
    );
    let data: Value = serde_json::from_slice(&std::fs::read(expected).unwrap()).unwrap();
    let cards = &data["cards"];
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let original = || {
        db.query_row("SELECT fsrs FROM flashcards WHERE id='s1'", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
    };
    let schedule = original();
    for field in ["userId", "language", "fsrs", "studiedAt", "audioUrl"] {
        let mut invalid = cards[0].clone();
        invalid[field] = json!("forged");
        assert!(serde_json::from_value::<Content>(invalid).is_err());
    }
    let before = version();
    for (key, value) in [
        ("front", " "),
        ("type", "INVALID"),
        ("vocabularyId", "other"),
        ("sourceEntryId", "ghost"),
    ] {
        let mut bad = cards[0].clone();
        bad[key] = json!(value);
        assert!(add(USER, Language::Ja, json!([cards[1], bad])).is_err());
    }
    assert!(add(USER, Language::En, json!([cards[0]])).is_err());
    assert!(add(USER, Language::Ja, json!([cards[1], cards[1]])).is_err());
    assert!(add("other", Language::Ja, json!([cards[1]])).is_err());
    assert!(add(USER, Language::Ko, json!([cards[1]])).is_err());
    assert_eq!(version(), before);
    db.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON flashcards WHEN NEW.id='c1' BEGIN SELECT RAISE(IGNORE); END;").unwrap();
    let before = version();
    assert!(add(USER, Language::Ja, cards.clone()).is_err());
    assert_eq!(version(), before);
    db.execute_batch("DROP TRIGGER fail").unwrap();
    for _ in 0..2 {
        let receipt = add(USER, Language::Ja, cards.clone()).unwrap();
        assert_eq!(
            json!(receipt),
            json!({"userId":USER,"language":"ja","ids":["v1","s1","g1","c1"]})
        );
        for expected in data["rows"].as_array().unwrap() {
            let row:String=db.query_row("SELECT json_object('id',id,'type',type,'front',front,'back',back,'phonetic',phonetic,
               'tags',tags,'part_of_speech',part_of_speech,'examples_json',examples_json,'source_entry_id',source_entry_id,
               'vocabulary_id',vocabulary_id,'studied_at',studied_at,'reps',json_extract(fsrs,'$.reps'),'state',json_extract(fsrs,'$.state'))
               FROM flashcards WHERE id=?1 AND user_id=?2 AND language='ja'",[expected["id"].as_str().unwrap(),USER],|r|r.get(0)).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&row).unwrap(), *expected);
        }
        assert_eq!(original(), schedule);
    }
    let fill = |lang| catalog.backfill_encounters(&path, USER, lang);
    db.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON term_occurrences BEGIN SELECT RAISE(IGNORE); END;",
    )
    .unwrap();
    let before = version();
    assert!(fill(Language::Ja).is_err());
    assert_eq!(version(), before);
    db.execute_batch("DROP TRIGGER fail").unwrap();
    for (i, lang) in [Language::Ja, Language::En, Language::Ko]
        .into_iter()
        .enumerate()
    {
        let mut result = json!(fill(lang).unwrap());
        result["list"] = json!(encounters::read(&path, USER, lang, 100).unwrap())["terms"].clone();
        assert_eq!(result, data["terms"][i]);
        let before = version();
        assert_eq!(
            json!(fill(lang).unwrap()),
            json!({"userId":USER,"language":lang,"terms":0,"occurrences":0})
        );
        assert_eq!(version(), before);
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM term_occurrences WHERE source='lookup'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        4
    );
    for case in data["pitch"].as_array().unwrap() {
        assert_eq!(
            json!(catalog.pitch_lexicon(case["query"].as_str().unwrap())),
            *case
        );
    }
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(fill(Language::En).is_err());
    assert!(add(USER, Language::Ja, cards.clone()).is_err());
}
