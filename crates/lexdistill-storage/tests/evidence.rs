use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

#[path = "evidence/assessment.rs"]
mod assessment;
#[path = "evidence/assessment_write.rs"]
mod assessment_write;
#[path = "evidence/decision.rs"]
mod decision;
#[path = "evidence/materials.rs"]
mod materials;
#[path = "evidence/paper_write.rs"]
mod paper_write;
#[path = "evidence/planned_open.rs"]
mod planned_open;
#[path = "evidence/question_import.rs"]
mod question_import;
#[path = "evidence/reading.rs"]
mod reading;
#[path = "evidence/reading_check.rs"]
mod reading_check;
#[path = "evidence/recommendations.rs"]
mod recommendations;
#[path = "evidence/study_plan.rs"]
mod study_plan;
#[path = "evidence/submission.rs"]
mod submission;
const USER: &str = "student_web_01";

#[test]
#[ignore = "replay all eight gateway tasks and compare result, history and retry semantics"]
fn submit_exam() {
    use lexdistill_storage::desktop::evidence::Goal;
    let (_dir, path, catalog, expected) = fixture("regular");
    let db = Connection::open(&path).unwrap();
    db.execute("DELETE FROM exam_attempts", []).unwrap();
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let before = (
        count("study_activity_logs"),
        count("skill_metrics"),
        count("quiz_attempts"),
    );
    for (name, goal) in [("IELTS", Goal::Ielts), ("JLPT_N2", Goal::JlptN2)] {
        let board = catalog.exam_board(&path, USER, goal).unwrap();
        assert!(
            board["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|q| q.get("answerIndex").is_none() && q.get("basis").is_none())
        );
        let first = &expected[format!("{name}-1")];
        let input = |r: &Value| json!({"itemId":r["item"]["id"],"round":r["round"],"response":r["response"]});
        for r in std::iter::once(first).chain(expected[name]["latest"].as_array().unwrap()) {
            let ms = chrono::DateTime::parse_from_rfc3339(r["answeredAt"].as_str().unwrap())
                .unwrap()
                .timestamp_millis();
            let saved = catalog
                .submit_exam(&path, USER, goal, input(r), ms)
                .unwrap();
            assert_eq!(&saved, r);
            assert_eq!(
                catalog
                    .submit_exam(&path, USER, goal, input(r), ms + 1000)
                    .unwrap(),
                saved
            );
        }
        assert_eq!(
            catalog.exam_board(&path, USER, goal).unwrap(),
            expected[name]
        );
        assert_eq!(
            &catalog
                .submit_exam(&path, USER, goal, input(first), 123)
                .unwrap(),
            first
        );
    }
    assert_eq!(count("exam_attempts"), 10);
    assert_eq!(
        before,
        (
            count("study_activity_logs"),
            count("skill_metrics"),
            count("quiz_attempts")
        )
    );
    let answer =
        json!({"itemId":"ielts-reading-park-v1","round":3,"response":{"type":"choice","index":1}});
    let submit =
        |command: Value| catalog.submit_exam(&path, USER, Goal::Ielts, command, 1738000000000);
    for (key, value) in [
        ("round", json!(1)),
        ("round", json!(4)),
        ("round", json!(0)),
        ("itemId", json!("n2-grammar-v1")),
        ("answerIndex", json!(2)),
        ("response", json!({"type":"choice","index":3})),
        (
            "response",
            json!({"type":"reflection","criterion":0,"text":"x","improvement":"y"}),
        ),
    ] {
        let mut bad = answer.clone();
        bad[key] = value;
        assert!(submit(bad).is_err(), "{key}");
    }
    let mut note = json!({"itemId":"ielts-writing-library-v1","round":2,"response":{"type":"reflection","criterion":0,"text":"  ","improvement":"y"}});
    assert!(submit(note.clone()).is_err());
    note["response"]["text"] = json!("😀".repeat(3001));
    assert!(submit(note).is_err());
    assert!(
        catalog
            .submit_exam(&path, "other", Goal::Ielts, answer.clone(), 123)
            .is_err()
    );
    db.execute(
        "UPDATE learner_language_profiles SET study_goal='CET6' WHERE language='en'",
        [],
    )
    .unwrap();
    assert!(submit(answer).is_err());
    assert_eq!(count("exam_attempts"), 10);
}

fn fixture(mode: &str) -> (tempfile::TempDir, std::path::PathBuf, Catalog, Value) {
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
            .arg(if mode == "reading" {
                "tests/reading_reference.ts"
            } else {
                "tests/evidence_reference.ts"
            })
            .arg(&path)
            .arg(&reference)
            .arg(mode)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    (dir, path, catalog, expected)
}

#[test]
#[ignore = "checks practice history, exam board and reviews against the Gateway"]
fn evidence_matches_gateway() {
    let (dir, path, catalog, expected) = fixture("regular");
    let db = Connection::open(&path).unwrap();
    use lexdistill_storage::desktop::evidence::Goal;
    for (language, lang) in [
        ("ja", Language::Ja),
        ("en", Language::En),
        ("ko", Language::Ko),
    ] {
        for (i, page) in expected[language].as_array().unwrap().iter().enumerate() {
            let actual = json!(
                catalog
                    .practice_history(&path, USER, lang, (i * 10) as u32)
                    .unwrap()
            );
            for key in [
                "userId",
                "language",
                "observations",
                "entries",
                "groups",
                "algorithmId",
                "algorithmVersion",
                "inputVersion",
            ] {
                assert_eq!(actual[key], page[key], "{language} page {i} {key}");
            }
        }
    }
    for (name, goal) in [("IELTS", Goal::Ielts), ("JLPT_N2", Goal::JlptN2)] {
        let board = json!(catalog.exam_board(&path, USER, goal).unwrap());
        assert_eq!(board, expected[name]);
        assert!(catalog.exam_board(&path, "another", goal).is_err());
        let item = board["items"][0]["id"].as_str().unwrap();
        assert_eq!(
            json!(catalog.exam_review(&path, USER, goal, item, 1).unwrap()),
            expected[format!("{name}-1")]
        );
        assert!(
            catalog
                .exam_review(&path, "another", goal, item, 1)
                .is_err()
        );
        assert!(catalog.exam_review(&path, USER, goal, item, 3).is_err());
    }
    db.execute(
        "UPDATE learner_language_profiles SET study_goal='CET6' WHERE language='en'",
        [],
    )
    .unwrap();
    assert!(catalog.exam_board(&path, USER, Goal::Ielts).is_err());
    let item = "ielts-reading-park-v1";
    assert!(
        catalog
            .exam_review(&path, USER, Goal::Ielts, item, 1)
            .is_ok()
    );
    assert!(
        catalog
            .practice_history(&path, USER, Language::En, 0)
            .is_ok()
    );
    for sql in [
        "UPDATE exam_attempts SET receipt_json=json_set(receipt_json,'$.round',9) WHERE goal='IELTS' AND round=1",
        "UPDATE exam_attempts SET receipt_json=json_set(receipt_json,'$.result.correct',json('true')) WHERE item_id='ielts-reading-park-v1' AND round=1",
        "UPDATE reading_attempts SET review_json=json_set(review_json,'$.selected','wrong') WHERE round=1",
        "UPDATE writing_grade_context SET model_id='altered'",
        "UPDATE assessment_versions SET item_key='invalid' WHERE language='en'",
        "UPDATE assessment_papers SET submission_json=json_set(submission_json,'$.results[0]',json('false')) WHERE mode='exam'",
        "UPDATE quiz_attempts SET is_correct=2 WHERE language='en'",
    ] {
        let copy = dir.path().join("broken.db");
        db.backup("main", &copy, None::<fn(rusqlite::backup::Progress)>)
            .unwrap();
        let corrupt = Connection::open(&copy).unwrap();
        assert!(corrupt.execute(sql, []).unwrap() > 0);
        assert!(
            catalog
                .practice_history(&copy, USER, Language::En, 10)
                .is_err(),
            "{sql}"
        );
        assert!(
            catalog
                .practice_history(&copy, USER, Language::Ko, 0)
                .is_ok()
        );
        if sql.contains("exam_attempts") {
            assert!(
                catalog
                    .exam_review(&copy, USER, Goal::Ielts, item, 1)
                    .is_err()
            );
        }
    }
}

#[test]
#[ignore = "checks spaced stages, assisted attempts and transfer against the Gateway"]
fn spaced_sets_match_gateway() {
    let (_dir, path, catalog, expected) = fixture("stages");
    let pages = expected["ko"].as_array().unwrap();
    for (i, page) in pages.iter().enumerate() {
        let actual = catalog
            .practice_history(&path, USER, Language::Ko, (i * 10) as u32)
            .unwrap();
        assert_eq!(&actual, page);
    }
}
