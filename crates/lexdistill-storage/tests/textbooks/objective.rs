use super::*;
use lexdistill_storage::desktop::textbooks::Write;
use rusqlite::params;

const USER: &str = "student_web_01";
#[test]
#[ignore = "uses Bun to generate Gateway grades and reopen Rust submissions"]
fn official_objective_submissions() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("practice.db");
    let catalog_file = dir.path().join("catalog.json");
    let expected = dir.path().join("expected.json");
    let actual = dir.path().join("actual.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&catalog_file)
            .status()
            .unwrap()
            .success()
    );
    let fixture = || {
        let mut cmd = Command::new("bun");
        cmd.arg("tests/textbooks_objective.ts")
            .arg(&path)
            .arg(&expected);
        cmd
    };
    assert!(fixture().status().unwrap().success());
    let catalog = Catalog::decode(&fs::read(catalog_file).unwrap()).unwrap();
    let data: Value = serde_json::from_slice(&fs::read(&expected).unwrap()).unwrap();
    let cases = data["cases"].as_array().unwrap();
    // A book without a source PDF uses its own answer and never grants partial credit.
    for (language, words) in [("ja", ["川", "海"]), ("ko", ["강", "바다"])] {
        let copy = dir.path().join(format!("{language}.db"));
        fs::copy(&path, &copy).unwrap();
        let db = Connection::open(&copy).unwrap();
        let mut exercise = data["exercises"][5].clone();
        exercise.as_object_mut().unwrap().remove("printedKey");
        exercise["answer"] = json!(words);
        db.execute(
            "UPDATE documents SET source_fingerprint=NULL, language=? WHERE id='practice'",
            [language],
        )
        .unwrap();
        db.execute(
            "UPDATE textbook_exercise_items SET answer_json=? WHERE id=?",
            params![exercise["answer"].to_string(), exercise["id"].as_str()],
        )
        .unwrap();
        for (answer, score, request) in [
            (
                json!([format!("　{} ", words[0]), words[1]]),
                100,
                "e0000000-0000-4000-8000-000000000000",
            ),
            (
                json!([words[0], words[0]]),
                0,
                "f0000000-0000-4000-8000-000000000000",
            ),
        ] {
            let write = json!({"kind":"submitExercise","documentId":"practice","input":{
                "exercise":exercise,"answer":answer,"chapterId":"lesson","language":language,"requestId":request
            }});
            let result = catalog
                .textbook_write(
                    &copy,
                    USER,
                    serde_json::from_value(write).unwrap(),
                    1800000000000,
                )
                .unwrap();
            let row = &result["attempt"];
            assert_eq!(row["grading"]["score"], score);
            assert_eq!(row["answer"][0], words[0]);
            assert_eq!(row["snapshot"]["language"], language);
            assert!(row["timeSpentMs"].is_null());
            assert_eq!(row["rubricVersion"], "textbook-grade-v1");
        }
    }
    let db = Connection::open(&path).unwrap();
    let submit = |v: &Value| {
        catalog.textbook_write(
            &path,
            USER,
            serde_json::from_value::<Write>(v.clone()).unwrap(),
            1800000000000,
        )
    };
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let counts = || {
        [
            count("practice_plan_runs"),
            count("practice_item_attempts"),
            count("quiz_attempts"),
        ]
    };
    let first = &cases[0]["request"];
    assert_eq!(counts(), [0, 0, 0]);
    for (i, answer) in [
        (0, json!(["fake"])),
        (1, json!(["dog", "dog"])),
        (2, json!(["we", "we", "go"])),
        (
            3,
            json!([{"left":"river","right":"water"},{"left":"river","right":"water"}]),
        ),
        (4, json!(["is"])),
        (5, json!(["unverified"])),
        (6, json!("subjective")),
    ] {
        let mut bad = first.clone();
        bad["input"]["exercise"] = data["exercises"][i].clone();
        bad["input"]["answer"] = answer;
        assert!(submit(&bad).is_err());
    }
    for (field, value) in [
        ("requestId", "bad-id"),
        ("language", "ja"),
        ("chapterId", "foreign"),
    ] {
        let mut bad = first.clone();
        bad["input"][field] = json!(value);
        assert!(submit(&bad).is_err(), "{field}");
    }
    let mut changed = first.clone();
    changed["input"]["exercise"]["answer"] = json!("tree");
    assert!(submit(&changed).is_err());
    let mut foreign = first.clone();
    foreign["documentId"] = json!("foreign");
    assert!(submit(&foreign).is_err());
    assert!(
        catalog
            .textbook_write(
                &path,
                "other",
                serde_json::from_value(first.clone()).unwrap(),
                0
            )
            .is_err()
    );
    let mut injected = first.clone();
    injected["input"]["score"] = json!(100);
    assert!(serde_json::from_value::<Write>(injected).is_err());
    db.execute_batch(
        "CREATE TRIGGER abort_grade BEFORE INSERT ON quiz_attempts
        BEGIN SELECT RAISE(ABORT,'score failure'); END;",
    )
    .unwrap();
    assert!(submit(first).is_err());
    assert_eq!(counts(), [0, 0, 0]);
    db.execute_batch("DROP TRIGGER abort_grade").unwrap();
    // An after-trigger can leave the answer intact but break its matching quiz evidence.
    db.execute_batch(
        "CREATE TRIGGER lose_grade AFTER INSERT ON quiz_attempts
        BEGIN DELETE FROM quiz_attempts WHERE id=NEW.id; END;",
    )
    .unwrap();
    assert!(submit(first).is_err(), "missing quiz evidence");
    assert_eq!(counts(), [0, 0, 0]);
    db.execute_batch("DROP TRIGGER lose_grade").unwrap();

    let (left, right) = std::thread::scope(|s| {
        let other = s.spawn(|| submit(first).unwrap());
        (submit(first).unwrap(), other.join().unwrap())
    });
    assert_eq!(left, right);
    assert_eq!(counts(), [1, 1, 1]);
    db.execute("UPDATE quiz_attempts SET score=55", []).unwrap();
    assert!(
        submit(first).is_err(),
        "replayed score must match the original evidence"
    );
    db.execute("UPDATE quiz_attempts SET score=0", []).unwrap();
    let mut normalized = first.clone();
    normalized["input"]["answer"] = json!([" tree "]);
    assert_eq!(submit(&normalized).unwrap(), left);
    let mut changed = first.clone();
    changed["input"]["answer"] = json!(["river"]);
    assert!(submit(&changed).is_err());
    let mut other = cases[2]["request"].clone();
    other["input"]["previousAttemptId"] = left["attempt"]["id"].clone();
    assert!(submit(&other).is_err());

    let mut results = vec![];
    for case in cases {
        let receipt = submit(&case["request"]).unwrap();
        assert_eq!(submit(&case["request"]).unwrap(), receipt);
        assert_eq!(receipt["requestId"], case["request"]["input"]["requestId"]);
        let mut row = receipt["attempt"].clone();
        results.push(row.clone());
        let fields = row.as_object_mut().unwrap();
        assert!(fields.remove("submittedAt").unwrap().is_string());
        assert!(fields.remove("gradedAt").unwrap().is_string());
        assert_eq!(row, case["expected"]);
        let score = row["grading"]["score"].as_i64().unwrap();
        assert!(db.prepare("SELECT 1 FROM quiz_attempts WHERE source_attempt_id=?1 AND user_id=?2
            AND question_id=?3 AND score=?4 AND max_score=100 AND is_correct=?5 AND time_spent_ms=2300
            AND submission_kind=?6 AND language='en' AND document_id='practice' AND chapter_id='lesson'").unwrap()
            .exists(params![row["id"].as_str(),USER,row["itemId"].as_str(),score,score==100,row["submissionKind"].as_str()]).unwrap());
    }
    let mut stale = cases[1]["request"].clone();
    stale["input"]["requestId"] = json!("a0000000-0000-4000-8000-000000000000");
    assert!(submit(&stale).is_err());
    let history = catalog
        .textbook_read(
            &path,
            USER,
            Request::Growth {
                document_id: "practice".into(),
                chapter_id: "lesson".into(),
            },
            0,
        )
        .unwrap();
    assert_eq!(history["summary"]["independentAttempts"], 5);
    assert_eq!(history["summary"]["revisionAttempts"], 1);
    let mut printed = cases[5]["request"].clone();
    db.execute(
        "UPDATE documents SET source_fingerprint=? WHERE id='practice'",
        ["b".repeat(64)],
    )
    .unwrap();
    assert_eq!(submit(&printed).unwrap()["attempt"], results[5]);
    printed["input"]["requestId"] = json!("b0000000-0000-4000-8000-000000000000");
    assert!(submit(&printed).is_err());
    assert_eq!(counts(), [5, 6, 6]);
    assert_eq!(count("ai_artifact_runs"), 0);
    fs::write(&actual, serde_json::to_vec(&results).unwrap()).unwrap();
    assert!(fixture().arg(&actual).status().unwrap().success());
}
