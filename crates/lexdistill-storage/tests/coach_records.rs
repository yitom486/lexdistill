use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;

#[test]
#[ignore = "checks coach writes against an isolated Gateway store"]
fn coach_records() {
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
    let study =
        |input| catalog.study_request(&path, USER, serde_json::from_value(input).unwrap(), NOW);
    let list = |lang: Option<&str>, resolved: Option<bool>| {
        study(json!({"operation":"studyMistakes","userId":USER,"language":lang,"resolved":resolved,"limit":1})).unwrap()
    };
    assert_eq!(list(None, None)["items"], json!([]));
    assert!(study(json!({"operation":"studyMistakes","userId":"other","limit":2})).is_err());
    let save = |key: &str, event: Value| {
        study(json!({"operation":"studyRecord","userId":USER,"requestId":key,"event":event}))
    };
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    let wrong = json!({"action":"record_mistake","userAnswer":"no",
      "question":{"id":"q","type":"FILL_IN_BLANK","prompt":"pick","content":"yes","correctAnswer":"yes","explanation":"ok","testedSkillId":"en.vocab","difficultyTier":2},
      "grading":{"questionId":"q","userSubmission":"no","isCorrect":false,"score":0,"explanation":"ok","correctAnswer":"yes","mistakeRecorded":true}});
    let mut bad = wrong.clone();
    bad["grading"]["questionId"] = json!("other");
    assert!(save("m", bad).is_err());
    let first = save("m", wrong.clone()).unwrap();
    assert_eq!(save("m", wrong.clone()).unwrap(), first);
    assert_eq!(count("SELECT count(*) FROM mistakes"), 1);
    assert_eq!(list(Some("ja"), None)["items"], json!([]));
    let entry = &list(None, Some(false))["items"][0];
    assert_eq!(entry["question"], wrong["question"]);
    assert_eq!(entry["lastGrading"], wrong["grading"]);
    let resolve =
        || study(json!({"operation":"studyResolve","userId":USER,"mistakeId":entry["id"]}));
    db.execute_batch("CREATE TRIGGER no_activity BEFORE INSERT ON study_activity_logs BEGIN SELECT RAISE(ABORT,'blocked');END;").unwrap();
    assert!(resolve().is_err());
    assert_eq!(count("SELECT is_resolved FROM mistakes"), 0);
    db.execute_batch("DROP TRIGGER no_activity;UPDATE learner_profiles SET target_language='ja';")
        .unwrap();
    db.execute_batch("INSERT OR IGNORE INTO learner_profiles(user_id,display_name,target_language,study_goal,learner_level,overall_level,retention_rate,updated_at) VALUES('student_web_01','one','ja','JLPT_N2','NOVICE','level',1,'now');").unwrap();
    assert!(resolve().is_err());
    db.execute_batch("UPDATE learner_profiles SET target_language='en',study_goal='CET6'")
        .unwrap();
    assert_eq!(resolve().unwrap(), resolve().unwrap());
    assert_eq!(
        count("SELECT mistakes_resolved_count FROM study_activity_logs"),
        1
    );
    assert_eq!(list(None, Some(true))["items"][0]["consecutiveCorrect"], 2);
    assert_eq!(list(None, Some(false))["items"], json!([]));
    let skill = |correct: bool| json!({"action":"upsert_skill","skillId":"ko.reading.test","skillName":"읽기","isCorrect":correct});
    assert!(save("m", skill(true)).is_err());
    assert_eq!(
        save("s1", skill(false)).unwrap(),
        save("s1", skill(false)).unwrap()
    );
    assert!(save("s1", skill(true)).is_err());
    save("s2", skill(true)).unwrap();
    assert_eq!(
        count(
            "SELECT total_attempts FROM skill_metrics WHERE language='ko' AND name='읽기' AND correct_attempts=1 AND proficiency=0.5 AND consecutive_errors=0"
        ),
        2
    );
    let attempt = json!({"action":"record_quiz_attempt","questionId":"q","testedSkillId":"en.vocab","userAnswer":"yes","score":1,"isCorrect":true});
    db.execute_batch("CREATE TRIGGER no_quiz BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'blocked');END;").unwrap();
    assert!(save("a", attempt.clone()).is_err());
    assert_eq!(count("SELECT count(*) FROM quiz_attempts"), 0);
    assert_eq!(count("SELECT count(*) FROM coach_progress_receipts"), 3);
    db.execute_batch("DROP TRIGGER no_quiz").unwrap();
    assert_eq!(
        save("a", attempt.clone()).unwrap(),
        save("a", attempt.clone()).unwrap()
    );
    assert_eq!(count("SELECT count(*) FROM quiz_attempts"), 1);
    assert_eq!(
        count("SELECT quizzes_count FROM study_activity_logs WHERE language='en'"),
        1
    );
    assert_eq!(count("SELECT count(*) FROM skill_metrics"), 1);
    db.execute_batch("INSERT INTO bank_questions(id,user_id,language,category,answer_type,level_source,status,prompt,explanation,skill_ids_json,citations_json,fingerprint,created_at)
        VALUES('q','student_web_01','en','test','FILL_BLANK','AI_ESTIMATE','VALIDATED','q','ok','[]','[]','fp','now');").unwrap();
    assert!(matches!(
        save("bank", wrong.clone()),
        Err(lexdistill_storage::desktop::catalog::PrepareError::BankAnswer)
    ));
    assert!(matches!(
        save("bank", attempt.clone()),
        Err(lexdistill_storage::desktop::catalog::PrepareError::BankAnswer)
    ));
    db.execute_batch("DELETE FROM bank_questions WHERE id='q';
        INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,correct_answer,explanation,tested_skill_id,created_at)
        VALUES('q','another','en','FILL_IN_BLANK','test','prompt','q','yes','ok','en.vocab','now');").unwrap();
    assert!(save("foreign", attempt.clone()).is_err());
    assert!(save("foreign", wrong).is_err());
    db.execute_batch("UPDATE quiz_questions SET user_id='student_web_01',tested_skill_id='en.other' WHERE id='q'").unwrap();
    assert!(save("mismatch", attempt).is_err());
    db.execute_batch("CREATE TRIGGER no_receipt BEFORE INSERT ON coach_progress_receipts BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(save("s3", skill(false)).is_err());
    assert_eq!(count("SELECT total_attempts FROM skill_metrics"), 2);
    assert_eq!(count("SELECT count(*) FROM coach_progress_receipts"), 4);
    assert!(study(json!({"operation":"studyMistakes","userId":USER,"limit":51})).is_err());
    db.execute_batch("UPDATE mistakes SET last_grading='{}'")
        .unwrap();
    assert!(study(json!({"operation":"studyMistakes","userId":USER,"limit":1})).is_err());
}
