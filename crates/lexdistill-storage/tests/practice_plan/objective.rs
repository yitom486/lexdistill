use super::*;
use lexdistill_storage::desktop::practice_plan::ObjectiveAnswer;
use std::path::Path;
const NOW: i64 = 1800000000000;
const EN: Language = Language::En;

fn seed(db: &Connection, id: &str, lang: Language, questions: &[Value]) {
    let blocks = json!([{"id":"b","kind":"QUIZ","gradingMode":"AUTO_IMMEDIATE","count":8}]);
    let language = json!(lang);
    db.execute("INSERT INTO practice_plan_runs(id,user_id,language,blocks_json,status,started_at,created_at)
      VALUES (?1,?2,?3,?4,'IN_PROGRESS','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')",
      params![id,USER,language.as_str(),blocks.to_string()]).unwrap();
    db.execute("INSERT INTO practice_collections(id,user_id,language,title,plan_run_id,block_id,grading_mode,created_at)
      VALUES (?1,?2,?3,'test',?1,'b','AUTO_IMMEDIATE','2026-12-01T00:00:00Z')",params![id,USER,language.as_str()]).unwrap();
    for (n, q) in questions.iter().enumerate() {
        db.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,sort_order,collected_at)
          VALUES (?1,?2,?3,?4,?5,?6,'2026-12-01T00:00:00Z')",
          params![format!("{id}_{n}"),USER,language.as_str(),id,q.to_string(),n as i64]).unwrap();
    }
}
fn request(run: &str, n: usize, answer: &str) -> ObjectiveAnswer {
    serde_json::from_value(
        json!({"runId":run,"itemId":format!("{run}_{n}"),"userAnswer":answer,"timeSpentMs":123}),
    )
    .unwrap()
}
fn question(id: &str) -> Value {
    json!({"id":id,"type":"FILL_IN_BLANK","prompt":"Fill","content":"I ___ yesterday.","testedSkillId":"en.grammar.past","correctAnswer":"went","acceptableVariants":["did go"],"difficultyTier":2,"explanation":"Past tense."})
}
fn rows(db: &Connection, table: &str) -> i64 {
    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}
fn reopen(path: &Path, dest: &Path, mode: &str) {
    assert!(
        Command::new("bun")
            .arg("tests/practice_plan_reference.ts")
            .arg(path)
            .arg(dest)
            .arg(mode)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
#[ignore = "objective answers are checked against the learning package before atomic completion"]
fn objective_run() {
    let (dir, path, catalog, expected) = fixture();
    let db = Connection::open(&path).unwrap();
    let cases = expected["objective"].as_array().unwrap();
    let items: Vec<_> = cases.iter().map(|c| c["question"].clone()).collect();
    seed(&db, "ordinary", EN, &items);
    let submit = |n, answer| {
        catalog.submit_practice_objective(
            &path,
            USER,
            EN,
            request("ordinary", n, answer),
            NOW + n as i64,
        )
    };
    let finish = || catalog.finalize_practice_run(&path, USER, EN, "ordinary", NOW + 1000);
    let before = rows(&db, "practice_item_attempts");
    assert!(finish().is_err());
    let long = "😀".repeat(5001);
    for c in ["", "  ", &long] {
        assert!(submit(0, c).is_err());
    }
    for (n, c) in cases.iter().enumerate() {
        let answer = c["answer"].as_str().unwrap();
        let saved = submit(n, answer).unwrap();
        assert_eq!(saved["gradingResult"]["isCorrect"], c["correct"], "{c}");
        assert_eq!(saved["timeSpentMs"], 123);
        assert_eq!(submit(n, answer).unwrap(), saved);
        assert!(submit(n, "different").is_err());
        if n == 0 {
            assert!(finish().is_err());
        }
    }
    assert_eq!(
        rows(&db, "practice_item_attempts"),
        before + cases.len() as i64
    );
    assert_eq!(rows(&db, "quiz_attempts"), 0);
    assert_eq!(rows(&db, "study_activity_logs"), 0);
    assert_eq!(rows(&db, "mistakes"), 0);
    db.execute_batch("CREATE TRIGGER reject_mistake BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    assert!(finish().is_err());
    assert_eq!(rows(&db, "quiz_attempts"), 0);
    assert_eq!(rows(&db, "study_activity_logs"), 0);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM skill_metrics WHERE skill_id='en.grammar.past'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER reject_mistake").unwrap();
    let completed = finish().unwrap();
    assert_eq!(completed["status"], "COMPLETED");
    assert_eq!(
        catalog
            .finalize_practice_run(&path, USER, EN, "ordinary", NOW + 3000)
            .unwrap(),
        completed
    );
    assert!(submit(0, "changed").is_err());
    assert_eq!(rows(&db, "quiz_attempts"), cases.len() as i64);
    assert_eq!(rows(&db, "mistakes"), 2);
    assert_eq!(
        db.query_row(
            "SELECT quizzes_count FROM study_activity_logs WHERE language='en'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        cases.len() as i64
    );
    let report = catalog
        .practice_summary(&path, USER, EN, "ordinary", NOW + 5000)
        .unwrap();
    assert_eq!(report["totalItems"], cases.len());
    assert_eq!(report["gradedCount"], cases.len());
    let dest = dir.path().join("graded.json");
    fs::write(&dest, expected.to_string()).unwrap();
    reopen(&path, &dest, "completed");
}
#[test]
#[ignore = "reject stale, out-of-scope, placement and subjective answers"]
fn objective_guards() {
    let (_dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    seed(&db, "guard", EN, &[question("guard")]);
    let submit =
        || catalog.submit_practice_objective(&path, USER, EN, request("guard", 0, "went"), NOW);
    let finish = || catalog.finalize_practice_run(&path, USER, EN, "guard", NOW);
    assert!(
        serde_json::from_value::<ObjectiveAnswer>(
            json!({"runId":"guard","itemId":"guard_0","userAnswer":"bad","isCorrect":true})
        )
        .is_err()
    );
    for (owner, lang) in [("other", EN), (USER, Language::Ja)] {
        assert!(
            catalog
                .submit_practice_objective(&path, owner, lang, request("guard", 0, "went"), NOW)
                .is_err()
        );
        assert!(
            catalog
                .finalize_practice_run(&path, owner, lang, "guard", NOW)
                .is_err()
        );
    }
    assert!(
        catalog
            .submit_practice_objective(&path, USER, EN, request("guard", 1, "went"), NOW)
            .is_err()
    );
    db.execute("INSERT INTO placement_exams(id,user_id,language,target_level,run_id,created_at) VALUES ('p',?1,'en','BEGINNER','guard','2026-12-20')",[USER]).unwrap();
    assert!(submit().is_err());
    db.execute("DELETE FROM placement_exams WHERE id='p'", [])
        .unwrap();
    for (key, val) in [
        ("type", "TRANSLATION"),
        ("testedSkillId", "ko.test"),
        ("correctAnswer", " "),
    ] {
        let mut bad = question("guard");
        bad[key] = json!(val);
        db.execute(
            "UPDATE practice_items SET question_json=? WHERE id='guard_0'",
            [bad.to_string()],
        )
        .unwrap();
        assert!(submit().is_err());
    }
    db.execute(
        "UPDATE practice_items SET question_json=? WHERE id='guard_0'",
        [question("guard").to_string()],
    )
    .unwrap();
    db.execute(
        "UPDATE practice_collections SET user_id='other' WHERE id='guard'",
        [],
    )
    .unwrap();
    assert!(submit().is_err());
    db.execute(
        "UPDATE practice_collections SET user_id=? WHERE id='guard'",
        [USER],
    )
    .unwrap();
    let saved = submit().unwrap();
    db.execute("UPDATE practice_item_attempts SET grading_result_json=json_set(grading_result_json,'$.isCorrect',json('false')) WHERE id=?",[saved["id"].as_str()]).unwrap();
    assert!(finish().is_err());
    assert_eq!(rows(&db, "quiz_attempts"), 0);
}

#[test]
#[ignore = "foreign active track does not receive Japanese or Korean practice"]
fn tracks() {
    let (_dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    for (id, lang, skill) in [
        ("jrun", Language::Ja, "jp.reading.test"),
        ("krun", Language::Ko, "ko.vocab.test"),
    ] {
        let mut q = question(id);
        q["testedSkillId"] = json!(skill);
        seed(&db, id, lang, &[q]);
        let saved = catalog
            .submit_practice_objective(&path, USER, lang, request(id, 0, "WENT"), NOW)
            .unwrap();
        assert_eq!(saved["gradingResult"]["isCorrect"], false);
        catalog
            .finalize_practice_run(&path, USER, lang, id, NOW)
            .unwrap();
        assert_eq!(catalog.mistakes(&path, USER, lang).unwrap().len(), 1);
    }
    assert!(catalog.mistakes(&path, USER, EN).unwrap().is_empty());
    assert_eq!(
        db.query_row(
            "SELECT total_quizzes_answered FROM learner_profiles WHERE user_id=?",
            [USER],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(rows(&db, "study_activity_logs"), 2);
}
