use super::answers::{answer_fixture, compare};
use super::{Command, Connection, GenerationRead, Language, Value, fs, json};
use lexdistill_storage::desktop::evidence::PaperView;

const USER: &str = "student_web_01";
const SCRIPT: &str = "tests/generation_subjective.ts";

#[test]
#[ignore = "compare retained answers to the Gateway and grade the same SQLite records there"]
fn subjective_round_trip() {
    let (temp, catalog) = answer_fixture(SCRIPT);
    let dir = temp.path();
    for lang in [Language::En, Language::Ja, Language::Ko] {
        let code = serde_json::to_value(lang).unwrap();
        let base = code.as_str().unwrap();
        let path = dir.join(format!("{base}-rust.db"));
        fs::copy(dir.join(format!("{base}.db")), &path).unwrap();
        let fixture: Value =
            serde_json::from_slice(&fs::read(dir.join(format!("{base}.json"))).unwrap()).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        let db = Connection::open(&path).unwrap();
        let version = || {
            db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let submit = |user: &str, lang, req: &Value, ms| {
            catalog.submit_generation_subjective(
                &path,
                user,
                lang,
                serde_json::from_value(req.clone()).unwrap(),
                ms,
            )
        };
        let first = &cases[0]["input"];
        let now = cases[0]["ms"].as_i64().unwrap();
        let review = || {
            catalog
                .generation_read(
                    &path,
                    USER,
                    lang,
                    GenerationRead::Paper {
                        task_id: first["taskId"].as_str().unwrap().into(),
                        paper_id: first["paperId"].as_str().unwrap().into(),
                        view: PaperView::Review,
                    },
                    now,
                )
                .unwrap()
        };
        let before = version();
        assert!(submit("other", lang, first, now).is_err());
        assert!(
            submit(
                USER,
                if lang == Language::En {
                    Language::Ja
                } else {
                    Language::En
                },
                first,
                now
            )
            .is_err()
        );
        let mut blank = first.clone();
        blank["userAnswer"] = json!("  ");
        assert!(submit(USER, lang, &blank, now).is_err());
        let mut objective = first.clone();
        objective["questionId"] = fixture["questionIds"][3].clone();
        assert!(submit(USER, lang, &objective, now).is_err());
        assert!(
            catalog
                .submit_generation_objective(
                    &path,
                    USER,
                    lang,
                    serde_json::from_value(first.clone()).unwrap(),
                    now
                )
                .is_err()
        );
        assert_eq!(before, version());
        for (i, case) in cases.iter().enumerate() {
            let ms = case["ms"].as_i64().unwrap();
            let actual = submit(USER, lang, &case["input"], ms).unwrap();
            assert_eq!(actual, case["result"]);
            let once = version();
            assert_eq!(
                submit(USER, lang, &case["input"], ms + 86400000).unwrap(),
                actual
            );
            assert_eq!(once, version());
            if i == 3 {
                for table in [
                    "quiz_attempts",
                    "mistakes",
                    "skill_metrics",
                    "study_activity_logs",
                ] {
                    assert!(
                        !db.prepare(&format!("SELECT 1 FROM {table}"))
                            .unwrap()
                            .exists([])
                            .unwrap()
                    );
                }
                let paper = review();
                assert!(
                    paper["items"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|item| item["reviewed"] == false)
                );
                assert!(!paper.to_string().contains("referenceAnswer"));
                assert!(!paper.to_string().contains("sampleAnswer"));
            }
        }
        assert_eq!(review()["items"][0]["reviewed"], true);
        let once = version();
        for (field, value) in [
            ("paperId", fixture["other"].clone()),
            ("questionId", fixture["questionIds"][1].clone()),
            ("timeSpentMs", json!(0)),
            ("userAnswer", json!("It rains")),
        ] {
            let mut changed = first.clone();
            changed[field] = value;
            assert!(submit(USER, lang, &changed, now).is_err(), "{field}");
        }
        assert!(
            catalog
                .submit_generation_objective(
                    &path,
                    USER,
                    lang,
                    serde_json::from_value(objective).unwrap(),
                    now
                )
                .is_err()
        );
        assert_eq!(once, version());
        compare(&db, &dir.join(format!("{base}-after.db")));
    }
    assert!(
        Command::new("bun")
            .arg(SCRIPT)
            .arg(dir)
            .arg("grade")
            .status()
            .unwrap()
            .success()
    );
    for lang in [Language::En, Language::Ja, Language::Ko] {
        let code = serde_json::to_value(lang).unwrap();
        let base = code.as_str().unwrap();
        let path = dir.join(format!("{base}-rust.db"));
        let db = Connection::open(&path).unwrap();
        let fixture: Value =
            serde_json::from_slice(&fs::read(dir.join(format!("{base}.json"))).unwrap()).unwrap();
        let version = || {
            db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let before = version();
        let replay = |index: usize| {
            let case = &fixture["cases"][index];
            catalog
                .submit_generation_subjective(
                    &path,
                    USER,
                    lang,
                    serde_json::from_value(case["input"].clone()).unwrap(),
                    case["ms"].as_i64().unwrap(),
                )
                .unwrap()
        };
        let grade = replay(1);
        assert_eq!(grade["status"], "GRADED");
        assert_eq!(grade["isCorrect"], false);
        assert_eq!(grade["score"], 0.65);
        assert_eq!(grade["grading"]["feedback"], "Review the tense");
        let failure = replay(2);
        assert_eq!(failure["status"], "GRADING_FAILED");
        assert_eq!(failure["gradingError"], "E_TEST");
        for key in ["grading", "score", "isCorrect"] {
            assert!(failure.get(key).is_none());
        }
        assert_eq!(before, version());
    }
}

#[test]
#[ignore = "concurrent retries, legacy receipts and a failed short-answer settlement"]
fn retention_is_durable() {
    let (temp, catalog) = answer_fixture(SCRIPT);
    let path = temp.path().join("en.db");
    let fixture: Value =
        serde_json::from_slice(&fs::read(temp.path().join("en.json")).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let submit = |i: usize| {
        let case = &fixture["cases"][i];
        catalog.submit_generation_subjective(
            &path,
            USER,
            Language::En,
            serde_json::from_value(case["input"].clone()).unwrap(),
            case["ms"].as_i64().unwrap(),
        )
    };
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
    };
    for index in [0, 4] {
        let barrier = std::sync::Barrier::new(2);
        let send = || {
            barrier.wait();
            submit(index).unwrap()
        };
        std::thread::scope(|scope| {
            let task = scope.spawn(send);
            assert_eq!(send(), fixture["cases"][index]["result"]);
            assert_eq!(task.join().unwrap(), fixture["cases"][index]["result"]);
        });
    }
    assert_eq!(count("bank_submissions"), 2);
    assert_eq!(count("quiz_attempts"), 1);
    db.execute_batch("UPDATE bank_submissions SET attempt_id=NULL,time_spent_ms=0;")
        .unwrap();
    for index in [0, 4] {
        assert_eq!(submit(index).unwrap(), fixture["cases"][index]["result"]);
    }
    assert_eq!(
        count("bank_submissions WHERE attempt_id IS NOT NULL AND time_spent_ms>0"),
        2
    );
    db.execute_batch(
        "CREATE TRIGGER fail_skill BEFORE UPDATE ON skill_metrics
        BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    let failed = submit(5).unwrap();
    assert_eq!(failed["status"], "GRADING_FAILED");
    assert_eq!(failed["gradingError"], "E_SETTLE_BANK_GRADE");
    assert!(failed.get("grading").is_none() && failed.get("score").is_none());
    db.execute_batch("DROP TRIGGER fail_skill;").unwrap();
    assert_eq!(submit(5).unwrap(), failed);
    assert_eq!(
        count("bank_submissions WHERE status='GRADING_FAILED' AND user_answer='IT   RAINS'"),
        1
    );
    assert_eq!(count("quiz_attempts"), 1);
    assert_eq!(
        count("skill_metrics WHERE total_attempts=1 AND correct_attempts=1"),
        1
    );
    assert_eq!(count("study_activity_logs WHERE quizzes_count=1"), 1);
    assert_eq!(count("learner_profiles WHERE total_quizzes_answered=1"), 1);
    assert_eq!(count("mistakes"), 0);
    db.execute_batch("UPDATE bank_submissions SET score=1 WHERE status='SUBMITTED';")
        .unwrap();
    assert!(submit(0).is_err());
    db.execute_batch("DELETE FROM quiz_attempts;").unwrap();
    assert!(submit(4).is_err());
    assert_eq!(count("quiz_attempts"), 0);
}
