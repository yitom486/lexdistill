use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};
#[path = "generation/answers.rs"]
mod answers;

const USER: &str = "student_web_01";
const SCRIPT: &str = "tests/objective_answer.ts";

#[test]
#[ignore = "compares ordinary quiz and dictation writes with the Gateway in both directions"]
fn matches_gateway_and_cross_replays() {
    let (temp, catalog) = answers::answer_fixture(SCRIPT);
    let dir = temp.path();
    for code in ["en", "ja", "ko"] {
        let path = dir.join(format!("{code}.db"));
        let after = dir.join(format!("{code}-after.db"));
        let reference: Vec<Value> =
            serde_json::from_slice(&fs::read(dir.join(format!("{code}.json"))).unwrap()).unwrap();
        for c in &reference {
            let mut request = c["input"].clone();
            let lang = serde_json::from_value(
                request
                    .as_object_mut()
                    .unwrap()
                    .shift_remove("language")
                    .unwrap(),
            )
            .unwrap();
            let ms = c["ms"].as_i64().unwrap();
            for (file, delay) in [(&path, 0), (&path, 100), (&after, 200)] {
                let result = catalog
                    .submit_quiz_answer(
                        file,
                        USER,
                        lang,
                        serde_json::from_value(request.clone()).unwrap(),
                        ms + delay,
                    )
                    .unwrap();
                assert_eq!(json!(result), c["result"]);
                request["timeSpentMs"] = json!(3210);
            }
        }
        answers::compare(&Connection::open(path).unwrap(), &after);
    }
    assert!(
        Command::new("bun")
            .arg(SCRIPT)
            .arg(dir)
            .arg("replay")
            .status()
            .unwrap()
            .success()
    );
    for code in ["en", "ja", "ko"] {
        answers::compare(
            &Connection::open(dir.join(format!("{code}.db"))).unwrap(),
            &dir.join(format!("{code}-after.db")),
        );
    }
}

#[test]
#[ignore = "SQLite rollback, tampering, ownership and concurrent submissions"]
fn rollback_scope_and_racing_retries() {
    let (dir, catalog) = answers::answer_fixture(SCRIPT);
    let path = dir.path().join("en.db");
    let db = Connection::open(&path).unwrap();
    let now = 1798300800000;
    let submit = |user, lang, question, answer: &str| {
        let payload = json!({"questionId":question, "submissionId":"retry", "userAnswer":answer, "timeSpentMs":40});
        catalog.submit_quiz_answer(
            &path,
            user,
            lang,
            serde_json::from_value(payload).unwrap(),
            now,
        )
    };
    let count = |table| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let wrong = || submit(USER, Language::En, "choice", " A ");
    for q in ["missing", "foreign", "essay"] {
        assert!(submit(USER, Language::En, q, "A").is_err());
    }
    assert!(submit("other", Language::En, "choice", "A").is_err());
    assert!(submit(USER, Language::Ko, "choice", "A").is_err());
    assert!(submit(USER, Language::En, "choice", " ").is_err());
    assert!(submit(USER, Language::En, "choice", &"🐈".repeat(5001)).is_err());
    db.execute_batch(
        "UPDATE quiz_questions SET tested_skill_id='ko.grammar.test' WHERE id='choice'",
    )
    .unwrap();
    assert!(wrong().is_err());
    db.execute_batch("UPDATE quiz_questions SET tested_skill_id='en.grammar.sample' WHERE id='choice';
      INSERT INTO bank_questions(id,user_id,language,category,answer_type,level_source,status,prompt,explanation,skill_ids_json,citations_json,fingerprint,created_at)
      VALUES('choice','student_web_01','en','GRAMMAR','MULTIPLE_CHOICE','AI_ESTIMATE','VALIDATED','P','E','[]','[]','fp','2026');").unwrap();
    assert!(wrong().is_err());
    db.execute_batch("DELETE FROM bank_questions WHERE id='choice';
      UPDATE learner_profiles SET target_language='ko';
      CREATE TRIGGER fail_mistake BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'failure'); END;").unwrap();
    assert!(wrong().is_err());
    for table in [
        "quiz_attempts",
        "study_activity_logs",
        "skill_metrics",
        "mistakes",
    ] {
        assert_eq!(count(table), 0);
    }
    db.execute_batch("DROP TRIGGER fail_mistake").unwrap();
    let start = std::sync::Barrier::new(2);
    let race = || {
        start.wait();
        json!(wrong().unwrap())
    };
    std::thread::scope(|threads| {
        let worker = threads.spawn(race);
        let saved = race();
        assert_eq!(saved, worker.join().unwrap());
        assert_eq!(saved["isCorrect"], false);
    });
    assert!(submit(USER, Language::En, "choice", "B").is_err());
    assert!(submit(USER, Language::En, "fill", "A").is_err());
    for table in [
        "quiz_attempts",
        "study_activity_logs",
        "skill_metrics",
        "mistakes",
    ] {
        assert_eq!(count(table), 1);
    }
    for sql in [
        "SELECT quizzes_count FROM study_activity_logs WHERE language='en'",
        "SELECT total_attempts FROM skill_metrics WHERE language='en'",
        "SELECT total_quizzes_answered FROM learner_language_profiles WHERE language='en'",
        "SELECT count(*) FROM learner_profiles WHERE target_language='ko' AND total_quizzes_answered=0",
        "SELECT count(*) FROM quiz_attempts WHERE user_answer='A' AND time_spent_ms=40",
    ] {
        assert_eq!(db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }
    db.execute("UPDATE quiz_attempts SET score=1", []).unwrap();
    assert!(wrong().is_err());
}
