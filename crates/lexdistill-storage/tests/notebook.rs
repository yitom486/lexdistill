use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;
#[test]
#[ignore = "checks mistakes and questions against the Gateway"]
fn notebook_matches_gateway() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/notebook_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    let en = Language::En;
    let ja = Language::Ja;
    let list = || json!(catalog.mistakes(&path, USER, en).unwrap());
    let items = list();
    assert_eq!(items.as_array().unwrap().len(), 1);
    assert_eq!(items[0]["correctAnswer"], "Yes");
    assert_eq!(items[0]["reviewNote"], "feedback");
    assert_eq!(items[0]["id"], expected["mistake"]);
    let retry = |n, answer: &str, lang, user: &str| {
        catalog.retry_mistake(&path,user,lang,
      &serde_json::from_value(json!({"mistakeId":"m","recordedAt":"2026-12-18T00:00:00Z","retryCount":n,"answer":answer})).unwrap(),NOW)
    };
    assert!(retry(0, "Yes", ja, USER).is_err());
    assert!(retry(0, "Yes", en, "someone").is_err());
    assert!(retry(0, "  ", en, USER).is_err());
    for (i, answer) in [" yes ", "no", "YES", "Yes"].into_iter().enumerate() {
        if i == 3 {
            db.execute_batch("CREATE TRIGGER fail_log BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'failure'); END;").unwrap();
            assert!(retry(i, answer, en, USER).is_err());
            assert_eq!(list()[0]["retryCount"], 3);
            db.execute_batch("DROP TRIGGER fail_log").unwrap();
        }
        let receipt = json!(retry(i, answer, en, USER).unwrap());
        for key in ["retryCount", "consecutiveCorrect", "isResolved"] {
            assert_eq!(receipt[key], expected["retries"][i][key]);
            assert_eq!(list()[0][key], receipt[key]);
        }
        assert_eq!(receipt["isCorrect"], i != 1);
        assert!(retry(i, answer, en, USER).is_err());
    }
    assert_eq!(db.query_row("SELECT mistakes_resolved_count,quizzes_count,cards_reviewed_count FROM study_activity_logs WHERE language='en'",[],|r|Ok((r.get::<_,i32>(0)?,r.get::<_,i32>(1)?,r.get::<_,i32>(2)?))).unwrap(),(1,0,0));
    for language in ["ja", "en", "ko"] {
        let lang = serde_json::from_value(json!(language)).unwrap();
        let rows = json!(catalog.questions(&path, USER, lang).unwrap());
        let ids: Vec<_> = rows.as_array().unwrap().iter().map(|q| &q["id"]).collect();
        assert_eq!(json!(ids), expected[language]);
    }
    // A completed lesson unlocks the matching question only for this user.
    let skill = expected["locked"].as_str().unwrap();
    let unlocked = || {
        json!(catalog.questions(&path, USER, ja).unwrap())
            .as_array()
            .unwrap()
            .iter()
            .any(|q| q["testedSkill"] == skill)
    };
    assert!(!unlocked());
    catalog
        .complete_lesson(&path, "someone", ja, skill, NOW)
        .unwrap();
    assert!(!unlocked());
    catalog
        .complete_lesson(&path, USER, ja, skill, NOW)
        .unwrap();
    assert!(unlocked());
    let question = json!({"id":"new","type":"FILL_BLANK","category":"unit","prompt":"Answer","content":"Hello","correctAnswer":"Hi","explanation":"greeting","testedSkill":"en.reading.test","difficultyTier":2,"acceptableVariants":["Hey"],"reading":{"setId":"1","title":"A","body":"passage"}});
    let save = |q: Value, lang, user: &str| {
        catalog.save_questions(
            &path,
            user,
            lang,
            &[serde_json::from_value(q).unwrap()],
            NOW,
        )
    };
    assert!(save(question.clone(), ja, USER).is_err());
    for _ in 0..2 {
        save(question.clone(), en, USER).unwrap();
    }
    assert!(save(question.clone(), en, "someone").is_err());
    let mut conflict = question;
    conflict["correctAnswer"] = json!("another");
    let mut another = conflict.clone();
    another["id"] = json!("uncommitted");
    let batch = [another, conflict].map(|q| serde_json::from_value(q).unwrap());
    assert!(
        catalog
            .save_questions(&path, USER, en, &batch, NOW)
            .is_err()
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM quiz_questions WHERE id='uncommitted'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(db.query_row("SELECT difficulty,json_extract(extras_json,'$.acceptableVariants[0]') FROM quiz_questions WHERE id='new'",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).unwrap(),(2,"Hey".into()));
    db.execute(
        "UPDATE learner_language_profiles SET learner_level='ADVANCED' WHERE language='en'",
        [],
    )
    .unwrap();
    let rows = json!(catalog.questions(&path, USER, en).unwrap());
    let saved: Vec<_> = rows
        .as_array()
        .unwrap()
        .iter()
        .filter(|q| q["id"] == "new")
        .collect();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0]["reading"]["body"], "passage");
    assert_eq!(saved[0]["correctAnswer"], "Hi");
}
