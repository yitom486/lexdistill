use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::PathBuf, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;
fn fixture() -> (tempfile::TempDir, PathBuf, Catalog, Connection) {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let c = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let path = d.path().join("exam.db");
    c.ensure_store(&path, USER, NOW).unwrap();
    let db = Connection::open(&path).unwrap();
    (d, path, c, db)
}
fn letters(db: &Connection, lang: &str, count: u32, hits: u32) {
    let key = if lang == "ja" {
        "jp.kana.a"
    } else {
        "ko.hangul.a"
    };
    db.execute("INSERT OR REPLACE INTO skill_metrics(user_id,skill_id,language,dimension,name,proficiency,total_attempts,correct_attempts,consecutive_errors,status) VALUES (?1,?2,?3,'LETTER','letter',0,?4,?5,0,'LEARNING')",params![USER,key,lang,count,hits]).unwrap();
}
fn count(db: &Connection, table: &str) -> i64 {
    db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}
#[test]
#[ignore = "uses bundled blueprints and real SQLite"]
fn starts_and_resumes_without_ordinary_practice_bypass() {
    let (_dir, path, c, db) = fixture();
    let start = |lang, level: &str| c.start_placement(&path, USER, lang, level, NOW);
    assert!(start(Language::En, "NOVICE").is_err());
    letters(&db, "ja", 14, 14);
    letters(&db, "ko", 15, 12);
    assert!(start(Language::Ja, "BEGINNER").is_err());
    assert_eq!(count(&db, "practice_plan_runs"), 0);
    letters(&db, "ja", 15, 12);
    for lang in [Language::Ja, Language::En, Language::Ko] {
        let first = start(lang, "BEGINNER").unwrap();
        let id = first["runId"].as_str().unwrap();
        assert_eq!(first["exam"]["runId"], id);
        assert_eq!(first["exam"]["blueprint"]["track"], json!(lang));
        assert_eq!(first["exam"]["blueprint"]["totalItems"], 20);
        assert_eq!(start(lang, "BEGINNER").unwrap(), first);
        assert!(start(lang, "ADVANCED").is_err());
        let items = c.practice_run_items(&path, USER, lang, id).unwrap();
        assert_eq!(items.len(), 20);
        assert_eq!(
            items
                .iter()
                .map(|v| (
                    v["question"]["content"].to_string(),
                    v["question"]["correctAnswer"].to_string()
                ))
                .collect::<HashSet<_>>()
                .len(),
            20
        );
        assert!(c.assemble_practice_run(&path, USER, lang, id, NOW).is_err());
        assert!(c.finalize_practice_run(&path, USER, lang, id, NOW).is_err());
        assert!(c.practice_runs(&path, USER, lang).unwrap().is_empty());
    }
    assert_eq!(count(&db, "practice_collections"), 3);
    assert_eq!(count(&db, "practice_items"), 60);
}
#[test]
#[ignore = "requires desktop catalog"]
fn atomic_start() {
    let (_dir, path, c, db) = fixture();
    db.execute_batch("CREATE TRIGGER stop_item AFTER INSERT ON practice_items BEGIN SELECT RAISE(ABORT,'disk full'); END;").unwrap();
    assert!(
        c.start_placement(&path, USER, Language::En, "ADVANCED", NOW)
            .is_err()
    );
    for table in [
        "practice_plan_runs",
        "placement_exams",
        "practice_items",
        "practice_collections",
    ] {
        assert_eq!(count(&db, table), 0);
    }
    db.execute_batch("DROP TRIGGER stop_item").unwrap();
    assert!(
        c.start_placement(&path, USER, Language::En, "ADVANCED", NOW)
            .is_ok()
    );
}

fn submit(
    c: &Catalog,
    path: &std::path::Path,
    lang: Language,
    start: &Value,
    wrong: impl Fn(usize, &Value) -> bool,
) {
    let run = start["runId"].as_str().unwrap();
    let items = c.practice_run_items(path, USER, lang, run).unwrap();
    for (i, item) in items.iter().enumerate() {
        let q = &item["question"];
        let answer = if wrong(i, q) {
            "wrong"
        } else {
            q["correctAnswer"].as_str().unwrap()
        };
        let req = || {
            serde_json::from_value(json!({"runId":run,"itemId":item["itemId"],"userAnswer":answer}))
                .unwrap()
        };
        assert!(
            c.submit_practice_objective(path, USER, lang, req(), NOW)
                .is_err()
        );
        let saved = c
            .submit_placement_answer(path, USER, lang, req(), NOW + i as i64)
            .unwrap();
        assert_eq!(
            saved,
            c.submit_placement_answer(path, USER, lang, req(), NOW + 200)
                .unwrap()
        );
    }
}
#[test]
#[ignore = "compares Rust with Gateway on the same frozen papers"]
fn three_language_verdict_and_levels() {
    let (d, path, c, db) = fixture();
    letters(&db, "ko", 15, 11);
    letters(&db, "ja", 15, 12);
    for (lang, passed) in [
        (Language::En, false),
        (Language::Ja, true),
        (Language::Ko, false),
        (Language::En, true),
    ] {
        let start = c
            .start_placement(&path, USER, lang, "BEGINNER", NOW)
            .unwrap();
        let id = start["exam"]["id"].as_str().unwrap();
        let run = start["runId"].as_str().unwrap();
        let finish = |owner, language, exam: &str, run: &str| {
            c.finish_placement(&path, owner, language, exam, run, NOW + 2000)
        };
        assert!(finish(USER, lang, id, run).is_err());
        submit(&c, &path, lang, &start, |_, q| {
            lang == Language::En && !passed && q["testedSkillId"] == "en.grammar.article"
        });
        assert!(finish("other", lang, id, run).is_err());
        assert!(finish(USER, lang, "other", run).is_err());
        assert!(finish(USER, lang, id, "other").is_err());
        assert_eq!(
            c.start_placement(&path, USER, lang, "BEGINNER", NOW + 200)
                .unwrap(),
            start
        );
        let copy = d.path().join(format!("{id}.db"));
        db.execute("VACUUM INTO ?", [copy.to_str().unwrap()])
            .unwrap();
        let output = d.path().join("receipt.json");
        assert!(
            Command::new("bun")
                .arg("tests/placement_reference.ts")
                .arg(&copy)
                .arg(id)
                .arg(&output)
                .status()
                .unwrap()
                .success()
        );
        let expected: Value = serde_json::from_slice(&fs::read(output).unwrap()).unwrap();
        let saved = finish(USER, lang, id, run).unwrap();
        assert_eq!(saved, expected);
        assert_eq!(saved["passed"], passed);
        assert_eq!(saved["graded"], 20);
        assert_eq!(saved["distinctItems"], 20);
        let attempts = count(&db, "quiz_attempts");
        assert!(finish(USER, lang, id, run).is_err());
        assert_eq!(count(&db, "quiz_attempts"), attempts);
        if passed {
            assert!(
                c.start_placement(&path, USER, lang, "BEGINNER", NOW + 3000)
                    .is_err()
            );
        }
        let main: String = db
            .query_row(
                "SELECT learner_level FROM learner_profiles WHERE user_id=?",
                [USER],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            main,
            if lang == Language::En && passed {
                "BEGINNER"
            } else {
                "NOVICE"
            }
        );
    }
    assert_eq!(count(&db, "quiz_attempts"), 80);
}
#[test]
#[ignore = "requires SQLite and bundled catalog"]
fn tampering_and_level_write_failure_roll_back() {
    let (_d, path, c, db) = fixture();
    let lang = Language::En;
    let s = c
        .start_placement(&path, USER, lang, "ADVANCED", NOW)
        .unwrap();
    let id = s["exam"]["id"].as_str().unwrap();
    let run = s["runId"].as_str().unwrap();
    submit(&c, &path, lang, &s, |_, _| false);
    let finish = || c.finish_placement(&path, USER, lang, id, run, NOW + 2000);
    let original: String = db
        .query_row(
            "SELECT grading_result_json FROM practice_item_attempts WHERE rowid=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    db.execute(
        "UPDATE practice_item_attempts SET grading_result_json='{}' WHERE rowid=1",
        [],
    )
    .unwrap();
    assert!(finish().is_err());
    db.execute(
        "UPDATE practice_item_attempts SET grading_result_json=? WHERE rowid=1",
        [original],
    )
    .unwrap();
    db.execute_batch("CREATE TRIGGER stop_level AFTER UPDATE OF learner_level ON learner_language_profiles BEGIN SELECT RAISE(ABORT,'disk full'); END;").unwrap();
    assert!(finish().is_err());
    assert_eq!(count(&db, "quiz_attempts"), 0);
    assert_eq!(count(&db, "skill_metrics"), 0);
    assert_eq!(
        c.practice_run(&path, USER, lang, run).unwrap()["run"]["status"],
        "IN_PROGRESS"
    );
    db.execute_batch("DROP TRIGGER stop_level").unwrap();
    assert_eq!(finish().unwrap()["level"], "ADVANCED");
    assert_eq!(count(&db, "quiz_attempts"), 20);
}

#[test]
#[ignore = "opens a seeded Gateway database and resumes a Gateway-created paper"]
fn gateway_start_and_reopen() {
    let (d, _path, c, _db) = fixture();
    let file = d.path().join("seeded.db");
    let result = d.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("tests/placement_reference.ts")
            .arg(&file)
            .arg("start")
            .arg(&result)
            .status()
            .unwrap()
            .success()
    );
    let previous: Value = serde_json::from_slice(&fs::read(result).unwrap()).unwrap();
    let lang = Language::En;
    let s = c
        .start_placement(&file, USER, lang, "BEGINNER", NOW)
        .unwrap();
    assert_eq!(s["runId"], previous["runId"]);
    let id = s["exam"]["id"].as_str().unwrap();
    let run = s["runId"].as_str().unwrap();
    submit(&c, &file, lang, &s, |_, _| false);
    let passed = c
        .finish_placement(&file, USER, lang, id, run, NOW + 1000)
        .unwrap();
    assert_eq!(passed["passed"], true);
    let next = c
        .start_placement(&file, USER, lang, "INTERMEDIATE", NOW + 2000)
        .unwrap();
    assert_ne!(next["runId"], s["runId"]);
    submit(&c, &file, lang, &next, |_, _| false);
    let done = c
        .finish_placement(
            &file,
            USER,
            lang,
            next["exam"]["id"].as_str().unwrap(),
            next["runId"].as_str().unwrap(),
            NOW + 3000,
        )
        .unwrap();
    assert_eq!(done["level"], "INTERMEDIATE");
}

#[test]
#[ignore = "replays an older paper with incomplete group coverage"]
fn full_marks_cannot_replace_missing_evidence() {
    let (_dir, path, c, db) = fixture();
    let lang = Language::En;
    let s = c
        .start_placement(&path, USER, lang, "BEGINNER", NOW)
        .unwrap();
    // Simulate a historical paper with enough flex questions but no inversion
    // and just one article question. The total is still 20 distinct questions.
    db.execute_batch(
        "UPDATE practice_items SET question_json=json_set(question_json,'$.testedSkillId','en.vocab.review')
         WHERE json_extract(question_json,'$.testedSkillId')='en.grammar.inversion'
         OR (json_extract(question_json,'$.testedSkillId')='en.grammar.article' AND rowid<>(
             SELECT min(rowid) FROM practice_items WHERE json_extract(question_json,'$.testedSkillId')='en.grammar.article'
         ));"
    ).unwrap();
    submit(&c, &path, lang, &s, |_, _| false);
    let saved = c
        .finish_placement(
            &path,
            USER,
            lang,
            s["exam"]["id"].as_str().unwrap(),
            s["runId"].as_str().unwrap(),
            NOW + 2000,
        )
        .unwrap();
    assert_eq!(saved["accuracy"], 1);
    assert_eq!(saved["distinctItems"], 20);
    assert_eq!(saved["uncoveredGroups"], json!(["inversion"]));
    assert_eq!(saved["groups"][2]["distinct"], 1);
    assert_eq!(saved["groups"][2]["thin"], true);
    assert_eq!(saved["failReasons"].as_array().unwrap().len(), 2);
    assert_eq!(saved["passed"], false);
    assert_eq!(saved["level"], "NOVICE");
}
