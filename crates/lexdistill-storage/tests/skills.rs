use lexdistill_storage::desktop::{cards::Language, skills};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "uses real Gateway skill records and learner-core evidence"]
fn radar_matches_gateway_and_isolates_language_owner_and_pending_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let result = dir.path().join("evidence.json");
    assert!(
        Command::new("bun")
            .arg("tests/skills_reference.ts")
            .arg(&path)
            .arg(&result)
            .status()
            .unwrap()
            .success()
    );
    let mut expected: Value = serde_json::from_slice(&std::fs::read(result).unwrap()).unwrap();
    // JS serializes whole-valued floats as integers.
    for radar in expected.as_array_mut().unwrap() {
        for row in radar["allMetrics"].as_array_mut().unwrap() {
            row["proficiency"] = Value::from(row["proficiency"].as_f64().unwrap());
        }
    }
    let user = "student_web_01";
    let read = |user, lang| serde_json::to_value(skills::read(&path, user, lang).unwrap()).unwrap();
    let mut db = Connection::open(&path).unwrap();
    for (i, lang) in [Language::En, Language::Ja, Language::Ko]
        .into_iter()
        .enumerate()
    {
        assert_eq!(read(user, lang), expected[i]);
    }
    let empty = read("fresh", Language::En);
    assert!(empty["evidence"]["accuracy"].is_null());
    assert!(empty["allMetrics"].as_array().unwrap().is_empty());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM learner_profiles WHERE user_id='fresh'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        0
    );
    db.execute(
        "UPDATE skill_metrics SET language='en' WHERE skill_id='jp.sound' AND user_id=?1",
        [user],
    )
    .unwrap();
    assert_eq!(read(user, Language::En), expected[0]);
    let pending = db.transaction().unwrap();
    pending.execute("UPDATE skill_metrics SET correct_attempts=6 WHERE skill_id='en.reading.main' AND user_id=?1",[user]).unwrap();
    assert_eq!(read(user, Language::En), expected[0]);
    pending.commit().unwrap();
    assert!(skills::read(&path, user, Language::En).is_err());
    assert_eq!(read(user, Language::Ko), expected[2]);
}
