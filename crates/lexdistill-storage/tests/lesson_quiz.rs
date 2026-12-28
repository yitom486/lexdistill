use lexdistill_storage::desktop::{cards::Language, catalog::Catalog, textbooks::Write};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command, sync::Barrier};

const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;

fn fixture() -> (tempfile::TempDir, Catalog, Vec<Value>) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("catalog.json");
    for (script, dest) in [
        (
            "../../apps/desktop/scripts/review-catalog.ts",
            file.as_path(),
        ),
        ("tests/lesson_quiz.ts", dir.path()),
    ] {
        assert!(
            Command::new("bun")
                .arg(script)
                .arg(dest)
                .status()
                .unwrap()
                .success()
        );
    }
    let cases = serde_json::from_slice(&fs::read(dir.path().join("cases.json")).unwrap()).unwrap();
    (
        dir,
        Catalog::decode(&fs::read(file).unwrap()).unwrap(),
        cases,
    )
}

fn request(value: &Value) -> Write {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
#[ignore = "compares offline questions to the real Gateway for stored and legacy lessons"]
fn matches_lesson_quiz_and_plays_from_the_saved_pool() {
    let (dir, catalog, cases) = fixture();
    let path = dir.path().join("lesson.db");
    let db = Connection::open(&path).unwrap();
    for case in cases {
        let req = &case["request"];
        let saved = catalog
            .textbook_write(&path, USER, request(req), NOW)
            .unwrap();
        assert_eq!(
            saved,
            catalog
                .textbook_write(&path, USER, request(req), NOW + 500)
                .unwrap()
        );
        for field in ["documentId", "lessonId", "language", "requestId"] {
            assert_eq!(saved[field], req[field]);
        }
        for field in ["bookTitle", "lessonTitle"] {
            assert_eq!(saved[field], case[field]);
        }
        let language = saved["language"].as_str().unwrap();
        let id = saved["collectionId"].as_str().unwrap();
        let source = format!("{}/one", req["documentId"].as_str().unwrap());
        assert!(db.query_row("SELECT user_id=? AND language=? AND source_ref=? AND intent='GENERATE_QUIZ' FROM practice_collections WHERE id=?",rusqlite::params![USER,language,source,id],|r|r.get::<_,bool>(0)).unwrap());
        let questions = saved["questions"].as_array().unwrap();
        assert_eq!(questions.len(), case["questions"].as_array().unwrap().len());
        for (i, q) in questions.iter().enumerate() {
            let mut expected = case["questions"][i].clone();
            expected["id"] = q["id"].clone();
            assert_eq!(*q, expected);
            let item=db.query_row("SELECT question_json FROM practice_items WHERE user_id=? AND language=? AND source_ref=? AND collection_id=? AND sort_order=?",
                rusqlite::params![USER,language,source,id,i as i64],|r| r.get::<_,String>(0)).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&item).unwrap(), expected);
            let qid = q["id"].as_str().unwrap();
            let objective = q["type"] != "TRANSLATION";
            assert_eq!(db.query_row("SELECT count(*) FROM quiz_questions WHERE id=? AND language=? AND user_id=? AND difficulty=2", [qid,language,USER],|r|r.get::<_,u32>(0)).unwrap(),u32::from(objective));
            if objective {
                let answer = json!({"questionId":qid,"submissionId":qid,"timeSpentMs":50,"userAnswer":q["correctAnswer"]});
                let result = catalog
                    .submit_quiz_answer(
                        &path,
                        USER,
                        serde_json::from_value(req["language"].clone()).unwrap(),
                        serde_json::from_value(answer).unwrap(),
                        NOW + 1000,
                    )
                    .unwrap();
                assert_eq!(result["isCorrect"], true);
            }
        }
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM practice_collections", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        4
    );
    assert_eq!(
        db.query_row(
            "SELECT target_language FROM learner_profiles WHERE user_id=?",
            [USER],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "en"
    );
    assert!(
        !catalog
            .questions(&path, USER, Language::Ja)
            .unwrap()
            .is_empty()
    );
}

#[test]
#[ignore = "checks transaction rollback, language and ownership, PDF review and concurrent retries"]
fn lesson_quiz_scope_and_replay() {
    let (dir, catalog, cases) = fixture();
    let path = dir.path().join("lesson.db");
    let db = Connection::open(&path).unwrap();
    let base = &cases[0]["request"];
    let submit = |v: &Value| catalog.textbook_write(&path, USER, request(v), NOW);
    let tables = ["practice_collections", "practice_items", "quiz_questions"];
    for table in tables {
        db.execute_batch(&format!(
            "CREATE TEMP TABLE initial_{table} AS SELECT * FROM {table}"
        ))
        .unwrap();
    }
    for change in [
        json!({"language":"ko"}),
        json!({"lessonId":"empty"}),
        json!({"lessonId":"missing"}),
        json!({"documentId":"private","language":"ja"}),
        json!({"requestId":"bad"}),
    ] {
        let mut v = base.clone();
        v.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        assert!(submit(&v).is_err());
    }
    let mut forged = base.clone();
    forged["questions"] = json!([]);
    assert!(serde_json::from_value::<Write>(forged).is_err());
    db.execute_batch("CREATE TRIGGER fail_pool BEFORE INSERT ON quiz_questions BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(submit(base).is_err());
    for table in tables {
        for (left, right) in [("", "initial_"), ("initial_", "")] {
            let sql = format!("SELECT * FROM {left}{table} EXCEPT SELECT * FROM {right}{table}");
            assert!(!db.prepare(&sql).unwrap().exists([]).unwrap(), "{table}");
        }
    }
    db.execute_batch("DROP TRIGGER fail_pool;UPDATE documents SET source_fingerprint=lower(hex(zeroblob(32))) WHERE id='book-en'").unwrap();
    let barrier = Barrier::new(2);
    let race = || {
        barrier.wait();
        submit(base).unwrap()
    };
    let saved = std::thread::scope(|scope| {
        let other = scope.spawn(race);
        let a = race();
        assert_eq!(a, other.join().unwrap());
        a
    });
    assert_eq!(saved["questions"].as_array().unwrap().len(), 11);
    assert!(
        !saved["questions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|q| q["type"] == "FILL_IN_BLANK")
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM practice_items", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        11
    );
    let mut changed = base.clone();
    changed["count"] = json!(2);
    assert!(submit(&changed).is_err());
    db.execute_batch("CREATE TEMP TABLE saved_items AS SELECT * FROM practice_items; UPDATE practice_items SET question_json='{}' WHERE sort_order=1").unwrap();
    assert!(submit(base).is_err());
    db.execute_batch("UPDATE practice_items SET question_json=(SELECT question_json FROM saved_items i WHERE i.id=practice_items.id)").unwrap();
    assert_eq!(submit(base).unwrap(), saved);
    db.execute(
        "UPDATE quiz_questions SET options=? WHERE id=?",
        rusqlite::params![
            r#"[{"key":"B","text":"cat"},{"key":"A","text":"boat"}]"#,
            saved["objectiveIds"][0].as_str().unwrap()
        ],
    )
    .unwrap();
    assert!(submit(base).is_err());
    db.execute_batch("DELETE FROM quiz_questions WHERE id LIKE 'q_txbook_%'")
        .unwrap();
    assert!(submit(base).is_err());
    let key = json!({"fingerprint":"0".repeat(64),"lesson":"1","group":"Part A","page":4,
        "model":"synthetic","runtime":"local","confirmedAt":"2026-12-25T00:00:00.000Z",
        "slots":[{"number":1,"answers":["home","residence"]}]});
    assert_eq!(db.execute("UPDATE textbook_exercise_items SET printed_key_json=? WHERE document_id='book-en' AND type='FILL_BLANK'",[key.to_string()]).unwrap(),1);
    let mut confirmed = base.clone();
    confirmed["requestId"] = json!("a0d7712c-d7e5-4d73-8027-137759d99287");
    let receipt = submit(&confirmed).unwrap();
    let fill = &receipt["questions"][1];
    assert_eq!(fill["correctAnswer"], "home");
    let answer = json!({"questionId":fill["id"],"submissionId":fill["id"],"timeSpentMs":50,"userAnswer":"residence"});
    let graded = catalog
        .submit_quiz_answer(
            &path,
            USER,
            Language::En,
            serde_json::from_value(answer).unwrap(),
            NOW + 1000,
        )
        .unwrap();
    assert_eq!(graded["isCorrect"], true);
    db.execute_batch(
        "UPDATE documents SET source_fingerprint=lower(hex(randomblob(32))) WHERE id='book-en'",
    )
    .unwrap();
    confirmed["requestId"] = json!("5d07ead0-e5c6-4132-830b-99d9150d19c3");
    assert!(submit(&confirmed).is_err());
}
