use super::*;
use lexdistill_storage::desktop::practice_plan::SubjectiveAnswers;
use std::path::Path;

const NOW: i64 = 1800000000000;
fn sample(path: &Path, language: &str) -> Value {
    let dest = path.with_extension("json");
    assert!(
        Command::new("bun")
            .arg("tests/practice_subjective.ts")
            .arg(path)
            .arg(&dest)
            .arg(language)
            .status()
            .unwrap()
            .success()
    );
    serde_json::from_slice(&fs::read(dest).unwrap()).unwrap()
}

fn request(items: &[Value]) -> SubjectiveAnswers {
    serde_json::from_value(json!({"runId":"mixed","items":items})).unwrap()
}

#[test]
#[ignore = "compares rule grades and mixed plan completion with the Gateway"]
fn subjective_mixed() {
    let (dir, _, catalog, _) = fixture();
    for (name, lang) in [
        ("en", Language::En),
        ("ko", Language::Ko),
        ("ja", Language::Ja),
    ] {
        let path = dir.path().join(format!("{name}.db"));
        let expected = sample(&path, name);
        let assess = |items: Value| {
            let req = json!({"operation":"studyAssess","userId":USER,"items":items});
            catalog.study_request(&path, USER, serde_json::from_value(req).unwrap(), NOW)
        };
        let input = &expected["items"];
        let first = input[0].clone();
        assert!(assess(json!([])).is_err());
        assert!(assess(json!([first, first])).is_err());
        let report = assess(input.clone()).unwrap();
        assert_eq!(
            report["languages"],
            json!(vec![name; input.as_array().unwrap().len()])
        );
        assert_eq!(report["data"], expected["batch"]);
        assert_eq!(
            assess(json!([first])).unwrap()["data"]["results"][0],
            expected["batch"]["results"][0]
        );
        let cases = expected["grades"].as_array().unwrap();
        let items: Vec<_> = cases.iter().map(|c| c["answer"].clone()).collect();
        let submit = |items: &[Value]| {
            catalog.submit_practice_subjective(&path, USER, lang, request(items), NOW)
        };
        let single = submit(&items[..1]).unwrap();
        assert_eq!(single, submit(&items[..1]).unwrap());
        let batch = submit(&items[1..]).unwrap();
        for (saved, case) in single.iter().chain(&batch).zip(cases) {
            assert_eq!(saved["gradingResult"], case["grade"]);
            assert_eq!(saved["userAnswer"], case["answer"]["userAnswer"]);
        }
        let obj =
            serde_json::from_value(json!({"runId":"mixed","itemId":"obj","userAnswer":"went"}))
                .unwrap();
        catalog
            .submit_practice_objective(&path, USER, lang, obj, NOW + 1)
            .unwrap();
        for path in [path.clone(), path.with_extension("db.graded")] {
            let attempts =
                catalog.practice_run(&path, USER, lang, "mixed").unwrap()["attempts"].clone();
            assert_eq!(attempts.as_array().unwrap().len(), items.len() + 1);
            let finish = || {
                catalog
                    .finalize_practice_run(&path, USER, lang, "mixed", NOW + 2)
                    .unwrap()
            };
            assert_eq!(finish(), finish());
            let db = Connection::open(path).unwrap();
            for (field, sql) in [
                (
                    "scores",
                    "SELECT json_array(question_id,user_answer,CAST(score AS INTEGER),is_correct) FROM quiz_attempts ORDER BY question_id",
                ),
                (
                    "wrong",
                    "SELECT json_array(question_id,last_user_submission) FROM mistakes ORDER BY question_id",
                ),
            ] {
                let data: Vec<Value> = db
                    .prepare(sql)
                    .unwrap()
                    .query_map([], |r| r.get::<_, String>(0))
                    .unwrap()
                    .map(|v| serde_json::from_str(&v.unwrap()).unwrap())
                    .collect();
                assert_eq!(json!(data), expected[field]);
            }
        }
    }
}

#[test]
#[ignore = "batch rollback, stale edits, recovery and forged grades"]
fn subjective_guards() {
    let (dir, _, catalog, _) = fixture();
    let path = dir.path().join("fresh.db");
    // Read the committed attempt from a second connection after each operation.
    let data = sample(&path, "en");
    let lang = Language::En;
    let db = Connection::open(&path).unwrap();
    let submit = |items: &[Value]| {
        catalog.submit_practice_subjective(&path, USER, lang, request(items), NOW)
    };
    let read = || catalog.practice_run(&path, USER, lang, "mixed");
    let a = data["grades"][1]["answer"].clone();
    let b = data["grades"][2]["answer"].clone();
    let invalid = |item: &str, answer: &str| json!({"itemId":item,"userAnswer":answer});
    assert!(serde_json::from_value::<SubjectiveAnswers>(json!({"runId":"mixed","items":[{"itemId":"sub0","userAnswer":"x","gradingResult":{"score":100}}]})).is_err());
    assert!(submit(&[]).is_err());
    for bad in [
        a.clone(),
        invalid("obj", "went"),
        invalid("none", "x"),
        invalid("sub2", " "),
        invalid("sub2", &"😀".repeat(5001)),
    ] {
        assert!(submit(&[a.clone(), bad]).is_err());
    }
    assert!(
        catalog
            .submit_practice_subjective(
                &path,
                "other",
                lang,
                request(std::slice::from_ref(&a)),
                NOW
            )
            .is_err()
    );
    assert!(
        catalog
            .submit_practice_subjective(
                &path,
                USER,
                Language::Ko,
                request(std::slice::from_ref(&a)),
                NOW
            )
            .is_err()
    );
    db.execute("INSERT INTO placement_exams(id,user_id,language,target_level,run_id,created_at) VALUES ('p',?1,'en','BEGINNER','mixed','2026-12-20')",[USER]).unwrap();
    assert!(submit(std::slice::from_ref(&a)).is_err());
    db.execute("DELETE FROM placement_exams WHERE id='p'", [])
        .unwrap();
    assert_eq!(read().unwrap()["attempts"], json!([]));
    db.execute_batch("INSERT INTO practice_item_attempts(id,run_id,block_id,item_id,status,user_answer,attempt_no,submitted_at,time_spent_ms)
      VALUES ('draft','mixed','batch','sub1','DRAFT','later',1,NULL,NULL),
      ('held','mixed','','sub2','SUBMITTED','公園で木がある',1,'2026-12-14T00:00:00.000Z',123);").unwrap();
    let mut edited = a;
    edited["previous"] = json!({"id":"draft","userAnswer":"old"});
    assert!(submit(std::slice::from_ref(&edited)).is_err());
    edited["previous"]["userAnswer"] = json!("later");
    assert!(submit(&[edited.clone(), b.clone()]).is_err());
    let mut resume = b;
    resume["previous"] = json!({"id":"held","userAnswer":"公園で木がある"});
    let mut conflict = resume.clone();
    conflict["userAnswer"] = json!("replaced");
    assert!(submit(&[edited.clone(), conflict]).is_err());
    let before = read().unwrap();
    let batch = [edited, resume];
    db.execute_batch("CREATE TRIGGER stop BEFORE UPDATE ON practice_item_attempts WHEN NEW.id='held' BEGIN SELECT RAISE(ABORT,'failure'); END;").unwrap();
    assert!(submit(&batch).is_err());
    assert_eq!(read().unwrap(), before);
    db.execute_batch("DROP TRIGGER stop;").unwrap();
    let saved = submit(&batch).unwrap();
    assert_eq!(saved, submit(&batch).unwrap());
    assert_eq!(saved[0]["id"], "draft");
    assert_eq!(saved[1]["id"], "held");
    assert_eq!(saved[1]["timeSpentMs"], 123);
    assert_eq!(saved[1]["submittedAt"], "2026-12-14T00:00:00.000Z");
    let legacy = path.with_extension("db.graded");
    let db = Connection::open(&legacy).unwrap();
    let original: String = db
        .query_row(
            "SELECT grading_result_json FROM practice_item_attempts WHERE item_id='sub1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for (key, value) in [
        ("score", json!(100)),
        ("accuracyRate", json!(1)),
        ("source", json!("other")),
        ("refinementSuggestion", json!("wrong")),
        ("isCorrect", json!(true)),
    ] {
        let mut grade: Value = serde_json::from_str(&original).unwrap();
        grade[key] = value;
        db.execute(
            "UPDATE practice_item_attempts SET grading_result_json=? WHERE item_id='sub1'",
            [grade.to_string()],
        )
        .unwrap();
        assert!(
            catalog.practice_run(&legacy, USER, lang, "mixed").is_err(),
            "{key}"
        );
        assert!(
            catalog
                .finalize_practice_run(&legacy, USER, lang, "mixed", NOW)
                .is_err()
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM quiz_attempts", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    for source in ["ai", "rule-fallback"] {
        let mut grade: Value = serde_json::from_str(&original).unwrap();
        grade["source"] = json!(source);
        db.execute(
            "UPDATE practice_item_attempts SET grading_result_json=? WHERE item_id='sub1'",
            [grade.to_string()],
        )
        .unwrap();
        // Model attempts remain readable but cannot be replayed as a local rule grade.
        assert!(catalog.practice_run(&legacy, USER, lang, "mixed").is_ok());
        assert!(
            catalog
                .finalize_practice_run(&legacy, USER, lang, "mixed", NOW)
                .is_err()
        );
        let answer = data["grades"][1]["answer"].clone();
        assert!(
            catalog
                .submit_practice_subjective(&legacy, USER, lang, request(&[answer]), NOW)
                .is_err()
        );
    }
    db.execute(
        "UPDATE practice_item_attempts SET grading_result_json=? WHERE item_id='sub1'",
        [original],
    )
    .unwrap();
    db.execute_batch("CREATE TRIGGER stop BEFORE UPDATE ON practice_plan_runs BEGIN SELECT RAISE(ABORT,'failure'); END;").unwrap();
    assert!(
        catalog
            .finalize_practice_run(&legacy, USER, lang, "mixed", NOW)
            .is_err()
    );
    for table in [
        "quiz_attempts",
        "mistakes",
        "study_activity_logs",
        "skill_metrics",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0,
            "{table}"
        );
    }
}
