use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;
#[test]
#[ignore = "compares alphabet practice and dictionary words to the Gateway"]
fn drills_match_gateway_and_replay_once() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("catalog.json");
    let db = dir.path().join("study.db");
    let reference = dir.path().join("drills.json");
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
            .arg("tests/drills_reference.ts")
            .arg(&db)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let mut expected: Value = serde_json::from_slice(&fs::read(reference).unwrap()).unwrap();
    let c = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let sql = Connection::open(&db).unwrap();
    sql.execute_batch("DELETE FROM skill_metrics; DELETE FROM study_activity_logs; DELETE FROM kana_practice_states; DELETE FROM learner_language_profiles; DELETE FROM learner_profiles;").unwrap();
    let words = |lang, script, count| {
        c.drill_words(
            &db,
            serde_json::from_value(json!({"language":lang,"script":script,"count":count})).unwrap(),
        )
    };
    for (lang, script) in [("ja", Some("KATAKANA")), ("ko", None)] {
        let mut got = json!(words(lang, script, 2).unwrap());
        for list in [&mut got, &mut expected[lang]] {
            for word in list.as_array_mut().unwrap() {
                word.as_object_mut().unwrap().remove("id").unwrap();
            }
        }
        assert_eq!(got, expected[lang]);
    }
    let submit = |user: &str, key: u32, id: &str, script: &str, correct: bool| {
        let answer=serde_json::from_value(json!({"requestId":format!("drill-{key:016}"),"itemId":id,"scriptType":script,"isCorrect":correct})).unwrap();
        c.record_drill(&db, user, answer, NOW + i64::from(key % 10) * 60000)
    };
    let count = |table| {
        sql.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert!(submit(USER, 1, "hangul_g", "HIRAGANA", true).is_err());
    assert!(submit(USER, 1, "kor", "KATAKANA", true).is_err());
    sql.execute_batch("CREATE TRIGGER stop AFTER UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(submit(USER, 0, "kana_a", "HIRAGANA", false).is_err());
    for table in [
        "skill_metrics",
        "kana_practice_states",
        "alphabet_practice_receipts",
        "study_activity_logs",
        "learner_profiles",
    ] {
        assert_eq!(count(table), 0);
    }
    sql.execute_batch("DROP TRIGGER stop").unwrap();
    for (i, a) in expected["answers"].as_array().unwrap().iter().enumerate() {
        let record =
            || json!(submit(USER, i as u32, "kana_a", "HIRAGANA", a.as_bool().unwrap()).unwrap());
        assert_eq!(record(), record());
        submit(USER, 10 + i as u32, "hangul_g", "CONSONANT", true).unwrap();
    }
    assert!(submit(USER, 0, "kana_a", "HIRAGANA", true).is_err());
    assert_eq!(count("alphabet_practice_receipts"), 10);
    for row in expected["metrics"].as_array().unwrap() {
        let got=sql.query_row("SELECT skill_id,language,name,proficiency,total_attempts,correct_attempts,consecutive_errors,status FROM skill_metrics WHERE user_id=?1 AND skill_id=?2",params![USER,row[0].as_str().unwrap()],|r|Ok(json!([r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,f64>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?,r.get::<_,i64>(6)?,r.get::<_,String>(7)?]))).unwrap();
        assert_eq!(got[3].as_f64(), row[3].as_f64());
        for i in [0, 1, 2, 4, 5, 6, 7] {
            assert_eq!(got[i], row[i]);
        }
    }
    let fsrs: String = sql
        .query_row("SELECT fsrs_json FROM kana_practice_states", [], |r| {
            r.get(0)
        })
        .unwrap();
    let actual: Value = serde_json::from_str(&fsrs).unwrap();
    for key in [
        "state",
        "dueAt",
        "lastReviewedAt",
        "reps",
        "lapses",
        "learningSteps",
        "scheduledDays",
    ] {
        assert_eq!(actual[key], expected["memory"]["fsrs"][key], "{key}");
    }
    for key in ["difficulty", "stability"] {
        let got = actual[key].as_f64().unwrap();
        let want = expected["memory"]["fsrs"][key].as_f64().unwrap();
        assert!((got - want).abs() < 1e-7, "{key}: {got} vs {want}");
    }
    for (lang, k, h) in [("ja", 5, 0), ("ko", 0, 5)] {
        assert_eq!(sql.query_row("SELECT quizzes_count,kana_count,hangul_count FROM study_activity_logs WHERE language=?1",[lang],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap(),(5,k,h));
    }
    assert_eq!(
        sql.query_row(
            "SELECT total_quizzes_answered FROM learner_profiles WHERE target_language='en'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    submit("other", 0, "kat", "KATAKANA", true).unwrap();
    let receipt = json!(submit(USER, 20, "kor", "COMPOUND", false).unwrap());
    sql.execute_batch(
        "INSERT INTO dictionary_sources
         (id,language,provider,version,source_url,license_name,license_url,attribution,entry_count,imported_at,enabled)
         VALUES('off','ko','user','1','','','','',1,'t',0);
         UPDATE local_dictionary_entries SET source_id='off' WHERE id='kor';",
    ).unwrap();
    assert!(words("ko", None, 8).is_err());
    assert!(submit(USER, 21, "kor", "COMPOUND", false).is_err());
    assert_eq!(
        json!(submit(USER, 20, "kor", "COMPOUND", false).unwrap()),
        receipt
    );
    assert_eq!(count("alphabet_practice_receipts"), 12);
    assert_eq!(count("kana_practice_states"), 2);
    sql.execute_batch("DELETE FROM local_dictionary_entries")
        .unwrap();
    assert!(words("ko", None, 8).is_err());
    assert!(words("ja", None, 8).is_err());
    assert!(submit(USER, 21, "kor", "COMPOUND", false).is_err());
}
