use super::answers::{answer_fixture, compare};
use lexdistill_storage::desktop::{cards::Language, evidence::GenerationAnswer};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::fs;

const USER: &str = "student_web_01";

#[test]
#[ignore = "compare generated objective receipts, attempts and progress to the Gateway"]
fn generated_answers_match_gateway() {
    let (temp, catalog) = answer_fixture("tests/generation_objective.ts");
    let dir = temp.path();
    for lang in [Language::En, Language::Ja, Language::Ko] {
        let code = serde_json::to_value(lang).unwrap();
        let base = code.as_str().unwrap();
        let path = dir.join(format!("{base}.db"));
        let expected: Value =
            serde_json::from_slice(&fs::read(dir.join(format!("{base}.json"))).unwrap()).unwrap();
        let cases = expected["cases"].as_array().unwrap();
        let db = Connection::open(&path).unwrap();
        let version = || {
            db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let submit = |user: &str, language, req: &Value, ms| {
            catalog.submit_generation_objective(
                &path,
                user,
                language,
                serde_json::from_value(req.clone()).unwrap(),
                ms,
            )
        };
        let request = &cases[0]["input"];
        let now = cases[0]["ms"].as_i64().unwrap();
        // A temporary review language must not write to the active profile or its mistake list.
        let isolated = dir.join(format!("{base}-inactive.db"));
        fs::copy(&path, &isolated).unwrap();
        let isolated_db = Connection::open(&isolated).unwrap();
        isolated_db
            .execute(
                "UPDATE learner_profiles SET target_language=?",
                [if lang == Language::En { "ko" } else { "en" }],
            )
            .unwrap();
        let start = std::sync::Barrier::new(2);
        let race = || {
            start.wait();
            catalog
                .submit_generation_objective(
                    &isolated,
                    USER,
                    lang,
                    serde_json::from_value(request.clone()).unwrap(),
                    now,
                )
                .unwrap()
        };
        std::thread::scope(|threads| {
            let worker = threads.spawn(race);
            assert_eq!(race(), cases[0]["result"]);
            assert_eq!(worker.join().unwrap(), cases[0]["result"]);
        });
        for sql in [
            "SELECT count(*) FROM mistakes WHERE language=?",
            "SELECT count(*) FROM quiz_attempts WHERE language=?",
            "SELECT total_quizzes_answered FROM learner_language_profiles WHERE language=?",
            "SELECT quizzes_count FROM study_activity_logs WHERE language=?",
        ] {
            assert_eq!(
                isolated_db
                    .query_row(sql, [base], |r| r.get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
        assert_eq!(
            isolated_db
                .query_row(
                    "SELECT total_quizzes_answered FROM learner_profiles WHERE user_id=?",
                    [USER],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        for sql in [
            "UPDATE generation_tasks SET status='CANCELLED'",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.skillIds[0]','other.test') WHERE ordinal=0",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.skillIds[1]','other.test') WHERE ordinal=0",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.difficultyTier',5) WHERE ordinal=0",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.category','WRITING') WHERE ordinal=0",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.answer.options[1].key','one') WHERE ordinal=0",
            "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.answer.correctKey','missing') WHERE ordinal=0",
        ] {
            let broken = dir.join(format!("{base}-broken.db"));
            fs::copy(&path, &broken).unwrap();
            let db = Connection::open(&broken).unwrap();
            assert!(db.execute(sql, []).unwrap() > 0);
            assert!(
                catalog
                    .submit_generation_objective(
                        &broken,
                        USER,
                        lang,
                        serde_json::from_value(request.clone()).unwrap(),
                        now
                    )
                    .is_err(),
                "{sql}"
            );
            assert!(
                !db.prepare("SELECT 1 FROM bank_submissions")
                    .unwrap()
                    .exists([])
                    .unwrap()
            );
        }
        let before = version();
        for (field, v) in [
            ("taskId", json!("unknown")),
            ("paperId", json!("unknown")),
            ("questionId", expected["questionIds"][3].clone()),
            ("userAnswer", json!(" ")),
            ("timeSpentMs", json!(3600001)),
            ("submissionId", json!("")),
        ] {
            let mut invalid = request.clone();
            invalid[field] = v;
            assert!(submit(USER, lang, &invalid, now).is_err(), "{field}");
        }
        for key in [
            "isCorrect",
            "userId",
            "correctAnswer",
            "score",
            "language",
            "testedSkillId",
        ] {
            let mut invalid = request.clone();
            invalid[key] = json!("forged");
            assert!(serde_json::from_value::<GenerationAnswer>(invalid).is_err());
        }
        assert!(submit("other", lang, request, now).is_err());
        assert!(
            submit(
                USER,
                if lang == Language::En {
                    Language::Ja
                } else {
                    Language::En
                },
                request,
                now
            )
            .is_err()
        );
        assert_eq!(before, version());
        db.execute_batch("CREATE TRIGGER block_mistake BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'rollback'); END;").unwrap();
        let failed = version();
        assert!(submit(USER, lang, request, now).is_err());
        assert_eq!(failed, version());
        for table in [
            "bank_submissions",
            "quiz_attempts",
            "skill_metrics",
            "mistakes",
            "study_activity_logs",
        ] {
            assert!(
                !db.prepare(&format!("SELECT 1 FROM {table}"))
                    .unwrap()
                    .exists([])
                    .unwrap(),
                "{table}"
            );
        }
        db.execute_batch("DROP TRIGGER block_mistake;").unwrap();
        for case in cases {
            let ms = case["ms"].as_i64().unwrap();
            let result = submit(USER, lang, &case["input"], ms).unwrap();
            assert_eq!(result, case["result"]);
            let once = version();
            assert_eq!(
                submit(USER, lang, &case["input"], ms + 86400000).unwrap(),
                result
            );
            assert_eq!(version(), once);
        }
        let once = version();
        for (field, value) in [
            ("timeSpentMs", json!(0)),
            ("userAnswer", json!("one")),
            ("questionId", expected["questionIds"][1].clone()),
            ("paperId", expected["other"].clone()),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(submit(USER, lang, &invalid, now).is_err(), "{field}");
        }
        assert_eq!(version(), once);
        compare(&db, &dir.join(format!("{base}-after.db")));
        db.execute(
            "UPDATE bank_submissions SET attempt_id=NULL,time_spent_ms=0 WHERE submission_id=?",
            [request["submissionId"].as_str().unwrap()],
        )
        .unwrap();
        let mut legacy = request.clone();
        legacy["timeSpentMs"] = json!(0);
        assert_eq!(
            submit(USER, lang, &legacy, now).unwrap(),
            cases[0]["result"]
        );
        compare(&db, &dir.join(format!("{base}-after.db")));
        db.execute_batch("UPDATE quiz_attempts SET score=1 WHERE is_correct=0;")
            .unwrap();
        assert!(submit(USER, lang, request, now).is_err());
        db.execute_batch("UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.answer.correctOrder',json('[1,1,0]')) WHERE ordinal=2;").unwrap();
        let mut corrupt = cases[7]["input"].clone();
        corrupt["submissionId"] = json!("corrupt");
        assert!(submit(USER, lang, &corrupt, now).is_err());
    }
}
