use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;
const DATE: &str = "2026-12-18";
#[test]
#[ignore = "checks desktop learning plans against the Gateway"]
fn planning_matches_gateway() {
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
            .arg("tests/planning_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let mut expected: Vec<Value> = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    let study =
        |input| catalog.study_request(&path, USER, serde_json::from_value(input).unwrap(), NOW);
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let first = version();
    for case in &expected {
        let mut view = study(json!({"operation":"studyPreview","userId":USER,"language":case["language"],"date":DATE})).unwrap();
        assert_eq!(view["language"], case["language"]);
        for key in ["id", "createdAt"] {
            view["plan"][key] = case["plan"][key].clone();
        }
        assert_eq!(view["plan"], case["plan"]);
    }
    assert_eq!(version(), first);
    let complete = |step: &str| {
        study(
            json!({"operation":"studyCompletion","userId":USER,"language":"en","date":"2026-12-17","stepId":step}),
        )
    };
    assert!(complete("missing").is_err());
    assert!(
        study(json!({"operation":"studyCompletion","userId":"other","stepId":"step_cards"}))
            .is_err()
    );
    assert!(study(json!({"operation":"studyPreview","userId":USER,"date":"2026-02-30"})).is_err());
    assert_eq!(version(), first);
    let saved = complete("step_cards").unwrap();
    assert_eq!(saved["stepId"], "step_cards");
    assert!(
        saved["plan"]["steps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == "step_cards" && v["done"] == true)
    );
    assert_eq!(saved, complete("step_cards").unwrap());
    let stamp = version();
    assert_eq!(
        saved["plan"],
        study(
            json!({"operation":"studyPreview","userId":USER,"language":"en","date":"2026-12-17"})
        )
        .unwrap()["plan"]
    );
    assert_eq!(stamp, version());
    assert_eq!(
        db.query_row(
            "SELECT completed_step_ids_json FROM daily_study_plans",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        r#"["step_cards"]"#
    );
    for case in &mut expected {
        let lang: Language = serde_json::from_value(case["language"].clone()).unwrap();
        assert_eq!(
            json!(catalog.level_info(&path, USER, lang, NOW).unwrap()),
            case["level"]
        );
        let route = json!(catalog.course_route(&path, USER, lang, NOW).unwrap());
        assert_eq!(route, case["route"]);
        let mut plan = json!(
            catalog
                .daily_plan(&path, USER, lang, Some(DATE), NOW)
                .unwrap()
        );
        assert_eq!(
            plan,
            json!(
                catalog
                    .daily_plan(&path, USER, lang, Some(DATE), NOW)
                    .unwrap()
            )
        );
        for field in ["id", "createdAt"] {
            assert!(plan[field].as_str().is_some_and(|s| !s.is_empty()));
            plan[field] = case["plan"][field].clone();
        }
        assert_eq!(plan, case["plan"]);
    }
    // A blank track must preview like a freshly initialized plan, even while
    // another connection holds the writer lock. Reject a forged unit check-in.
    let fresh = dir.path().join("fresh.db");
    catalog.ensure_store(&fresh, USER, NOW).unwrap();
    let blank = Connection::open(&fresh).unwrap();
    blank
        .execute_batch("DELETE FROM flashcards; BEGIN IMMEDIATE;")
        .unwrap();
    let request =
        |input| catalog.study_request(&fresh, USER, serde_json::from_value(input).unwrap(), NOW);
    let mut draft =
        request(json!({"operation":"studyPreview","userId":USER})).unwrap()["plan"].clone();
    assert_eq!(draft["language"], "en");
    blank.execute_batch("ROLLBACK").unwrap();
    let unit = draft["steps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v.get("courseUnitId").is_some())
        .unwrap();
    assert!(
        request(json!({"operation":"studyCompletion","userId":USER,"stepId":unit["id"]})).is_err()
    );
    for table in [
        "daily_study_plans",
        "learner_language_profiles",
        "flashcards",
        "unit_progress",
    ] {
        assert_eq!(
            blank
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    let initialized = catalog
        .daily_plan(&fresh, USER, Language::En, None, NOW)
        .unwrap();
    draft["id"] = initialized["id"].clone();
    assert_eq!(draft, initialized);
    // Reopen a Rust plan through the normal Gateway and answer its first question.
    assert!(
        Command::new("bun")
            .arg("tests/planning_reference.ts")
            .arg(&path)
            .arg(&reference)
            .arg("resume")
            .status()
            .unwrap()
            .success()
    );
    let resumed = catalog
        .daily_plan(&path, USER, Language::En, Some(DATE), NOW)
        .unwrap();
    let gateway: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    assert_eq!(resumed, gateway);
    assert_eq!(resumed["warmup"]["history"].as_array().unwrap().len(), 1);
    assert!(resumed["warmup"]["current"].get("answer").is_none());
    assert!(resumed["warmup"].get("queue").is_none());

    let today = || {
        catalog
            .daily_plan(&path, USER, Language::Ko, None, NOW)
            .unwrap()
    };
    let novice = today();
    db.execute_batch(r#"UPDATE learner_language_profiles SET learner_level='BEGINNER' WHERE language='ko';
        INSERT INTO practice_plan_runs(id,user_id,language,blocks_json,started_at,created_at)
        VALUES('run','student_web_01','ko','[{"id":"b","kind":"QUIZ","gradingMode":"AUTO_IMMEDIATE","count":2}]','t','t');
        INSERT INTO practice_item_attempts(id,run_id,block_id,item_id,status) VALUES
        ('a','run','b','one','SUBMITTED'),('b','run','b','one','GRADED');
        INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,created_at,updated_at)
        VALUES('book','student_web_01','教材','user','ko','','{"id":"book","shortTitle":"书","title":"教材","language":"KO","lessons":[{"id":"l","lessonNumber":1,"title":"Unit 3"}]}','t','t');
        INSERT INTO reading_positions VALUES('student_web_01','book','{"lessonId":"l"}','t');"#).unwrap();
    let preview = || {
        study(json!({"operation":"studyPreview","userId":USER,"language":"ko"})).unwrap()["plan"]
            .clone()
    };
    let has_practice = |plan: Value| {
        plan["steps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["kind"] == "PRACTICE_PLAN")
    };
    db.execute_batch(
        "INSERT INTO placement_exams(id,user_id,language,target_level,run_id,created_at)
        VALUES('check','student_web_01','ko','BEGINNER','run','t');",
    )
    .unwrap();
    assert!(!has_practice(preview()));
    db.execute(
        "UPDATE practice_plan_runs SET status='COMPLETED',completed_at=?1",
        [novice["planDate"].as_str().unwrap()],
    )
    .unwrap();
    assert!(!has_practice(preview()));
    db.execute_batch("DELETE FROM placement_exams WHERE id='check';UPDATE practice_plan_runs SET status='IN_PROGRESS',completed_at=NULL;").unwrap();
    let stamp = version();
    let refreshed = preview();
    assert!(has_practice(refreshed.clone()));
    assert_eq!(stamp, version());
    let upgraded = today();
    assert_eq!(refreshed, upgraded);
    assert_eq!(novice["id"], upgraded["id"]);
    assert_eq!(upgraded, today());
    assert_eq!(upgraded["steps"][1]["title"], "精读《教材》Unit 3");
    let last = upgraded["steps"].as_array().unwrap().last().unwrap();
    assert_eq!(last["currentCount"], 1);
    assert_eq!(last["done"], false);
    db.execute(
        "UPDATE practice_plan_runs SET status='COMPLETED',completed_at=?1",
        [upgraded["planDate"].as_str().unwrap()],
    )
    .unwrap();
    assert_eq!(
        today()["steps"].as_array().unwrap().last().unwrap()["done"],
        true
    );
    let prior = catalog
        .daily_plan(&path, USER, Language::Ko, Some(DATE), NOW)
        .unwrap();
    assert_eq!(prior["steps"][1]["id"], "step_alphabet");
    assert_ne!(prior["id"], upgraded["id"]);
    assert_ne!(
        catalog
            .daily_plan(&path, "second", Language::Ko, None, NOW)
            .unwrap()["id"],
        upgraded["id"]
    );
    db.execute_batch("UPDATE kana_practice_states SET consecutive_errors=1 WHERE kana_id='kana_a'")
        .unwrap();
    let route = json!(
        catalog
            .course_route(&path, USER, Language::Ja, NOW)
            .unwrap()
    );
    assert_eq!(route["units"][0]["status"], "mastered");
    assert_eq!(route["units"][0]["needsReview"], true);
    assert_eq!(route["units"][2]["status"], "mastered");
    assert!(
        catalog
            .daily_plan(&path, USER, Language::Ja, Some("2026-02-30"), NOW)
            .is_err()
    );
    db.execute_batch("UPDATE daily_study_plans SET warmup_json='{}' WHERE language='ja';DELETE FROM unit_progress;").unwrap();
    assert!(
        catalog
            .daily_plan(&path, USER, Language::Ja, Some(DATE), NOW)
            .is_err()
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM unit_progress", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
#[ignore = "compares desktop warmup and step writes with the Gateway"]
fn plan_actions_match_gateway_and_reject_stale_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("actions.db");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("actions.json");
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
            .arg("tests/planning_reference.ts")
            .arg(&path)
            .arg(&reference)
            .arg("actions")
            .status()
            .unwrap()
            .success()
    );
    let c = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let mut expected: Value = serde_json::from_slice(&fs::read(reference).unwrap()).unwrap();
    let apply = |user: &str, cmd: &Value| {
        c.update_warmup(
            &path,
            user,
            serde_json::from_value(cmd.clone()).unwrap(),
            NOW,
        )
    };
    let command = expected["cases"][0]["command"].clone();
    let saved = || {
        db.query_row(
            "SELECT warmup_json,completed_step_ids_json FROM daily_study_plans WHERE language='en'",
            [],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .unwrap()
    };
    let before = saved();
    db.execute_batch(
        "CREATE TRIGGER stop_warmup AFTER UPDATE OF warmup_json ON daily_study_plans
        BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert!(apply(USER, &command).is_err());
    assert_eq!(saved(), before);
    db.execute_batch("DROP TRIGGER stop_warmup;").unwrap();
    assert!(apply("other", &command).is_err());
    for (field, bad) in [
        ("date", json!("2026-12-19")),
        ("language", json!("ja")),
        ("planId", json!("unknown")),
        ("revision", json!(1)),
        ("action", json!({"type":"resume"})),
        ("action", json!({"type":"duration","minutes":3})),
        (
            "action",
            json!({"type":"answer","choice":0,"itemId":"wrong"}),
        ),
    ] {
        let mut invalid = command.clone();
        invalid[field] = bad;
        assert!(apply(USER, &invalid).is_err());
    }
    assert_eq!(saved(), before);
    fn normalize(v: &mut Value) {
        for row in v["history"].as_array_mut().unwrap() {
            assert!(row["answeredAt"].as_str().unwrap().ends_with('Z'));
            row.as_object_mut().unwrap().remove("answeredAt");
        }
    }
    for case in expected["cases"].as_array_mut().unwrap() {
        let command = &case["command"];
        if command["action"]["type"] == "resume" {
            let mut invalid = command.clone();
            invalid["action"] = json!({"type":"replace"});
            assert!(apply(USER, &invalid).is_err());
        }
        let mut actual = if command["action"]["type"] == "answer" {
            let barrier = std::sync::Barrier::new(2);
            let submit = || {
                barrier.wait();
                apply(USER, command)
            };
            let (first, second) = std::thread::scope(|scope| {
                let first = scope.spawn(submit);
                let second = submit();
                (first.join().unwrap(), second)
            });
            assert_ne!(first.is_ok(), second.is_ok());
            first.or(second).unwrap()
        } else {
            apply(USER, command).unwrap()
        };
        let snapshot = saved();
        assert!(apply(USER, command).is_err());
        assert_eq!(saved(), snapshot);
        normalize(&mut actual);
        normalize(&mut case["state"]);
        assert_eq!(actual, case["state"]);
    }
    let mut after = command.clone();
    after["revision"] = json!(7);
    for action in [
        json!({"type":"pause"}),
        json!({"type":"duration","minutes":2}),
        json!({"type":"replace"}),
    ] {
        after["action"] = action;
        assert!(apply(USER, &after).is_err());
    }
    let finish = |user: &str, step: &str, date: &str| {
        c.complete_plan_step(
            &path,
            user,
            serde_json::from_value(
                json!({"date":date,"language":"en","planId":command["planId"],"stepId":step}),
            )
            .unwrap(),
            NOW,
        )
    };
    let before = saved();
    assert!(finish("other", "step_cards", DATE).is_err());
    assert!(finish(USER, "step_cards", "2026-12-19").is_err());
    assert!(finish(USER, "missing", DATE).is_err());
    assert!(finish(USER, "step_unit_en-u-starter", DATE).is_err());
    assert_eq!(saved(), before);
    db.execute_batch(
        "CREATE TRIGGER stop_step AFTER UPDATE OF completed_step_ids_json ON daily_study_plans
        BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert!(finish(USER, "step_cards", DATE).is_err());
    assert_eq!(saved(), before);
    db.execute_batch("DROP TRIGGER stop_step;").unwrap();
    // A manual completion must preserve the frozen template and warmup verbatim.
    db.execute_batch(
        "CREATE TRIGGER frozen BEFORE UPDATE OF steps_json,warmup_json ON daily_study_plans
        BEGIN SELECT RAISE(ABORT,'unexpected plan rewrite'); END;",
    )
    .unwrap();
    let mut plan = finish(USER, "step_cards", DATE).unwrap();
    assert_eq!(plan, finish(USER, "step_cards", DATE).unwrap());
    assert_eq!(saved().1, r#"["step_cards"]"#);
    normalize(&mut plan["warmup"]);
    normalize(&mut expected["plan"]["warmup"]);
    assert_eq!(plan, expected["plan"]);
    for table in [
        "unit_progress",
        "study_activity_logs",
        "quiz_attempts",
        "skill_metrics",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, u32>(0))
                .unwrap(),
            0
        );
    }
}
