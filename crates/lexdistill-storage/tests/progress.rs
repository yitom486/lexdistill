use lexdistill_storage::desktop::{cards::Language, progress};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "runs the original Gateway repository against an isolated reference database"]
fn profile_and_day_match_the_gateway_across_languages_and_midnight() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("native.db");
    let result = dir.path().join("progress.json");
    assert!(
        Command::new("bun")
            .arg("tests/progress_reference.ts")
            .arg(dir.path().join("reference.db"))
            .arg(&path)
            .arg(&result)
            .status()
            .unwrap()
            .success()
    );
    let mut expected: Vec<Value> = serde_json::from_slice(&std::fs::read(result).unwrap()).unwrap();
    let uid = "student_web_01";
    let end = chrono::DateTime::parse_from_rfc3339("2026-12-19T23:59:59.999Z")
        .unwrap()
        .timestamp_millis();
    for (i, (user, language, at)) in [
        (uid, None, end),
        (uid, Some(Language::En), end),
        (uid, Some(Language::Ko), end),
        (uid, None, end + 1),
        ("fresh", None, end),
    ]
    .into_iter()
    .enumerate()
    {
        let got =
            serde_json::to_value(progress::snapshot(&path, user, language, at).unwrap()).unwrap();
        if i == 2 || i == 4 {
            // The reference creates missing profiles with its wall clock.
            assert_eq!(got["profile"]["updatedAt"], "2026-12-19T23:59:59.999Z");
            expected[i]["profile"]["updatedAt"] = got["profile"]["updatedAt"].clone();
        }
        // JavaScript serializes whole-valued floats without the decimal part.
        for key in ["overallProficiency", "retentionRate", "examTargetScore"] {
            if let Some(x) = expected[i]["profile"][key].as_f64() {
                expected[i]["profile"][key] = Value::from(x);
            }
        }
        assert_eq!(got, expected[i]);
    }
    let mut db = Connection::open(&path).unwrap();
    // An ordinary read doesn't need the writer lock or see uncommitted activity.
    let pending = db.transaction().unwrap();
    pending
        .execute(
            "UPDATE study_activity_logs SET cards_reviewed_count=50 WHERE id='a'",
            [],
        )
        .unwrap();
    let still_saved = progress::snapshot(&path, uid, None, end).unwrap();
    assert_eq!(serde_json::to_value(still_saved).unwrap(), expected[0]);
    pending.rollback().unwrap();

    // A failed first read must roll back both new profile rows.
    db.execute_batch(
        "INSERT INTO study_activity_logs(id,user_id,language,activity_date) VALUES
        ('d','new','en','2026-12-19'),('e','new','en','2026-12-19')",
    )
    .unwrap();
    assert!(progress::snapshot(&path, "new", None, end).is_err());
    let created: i64 = db
        .query_row(
            "SELECT (SELECT count(*) FROM learner_profiles WHERE user_id='new')
        + (SELECT count(*) FROM learner_language_profiles WHERE user_id='new')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(created, 0);

    db.execute("INSERT INTO study_activity_logs(id,user_id,language,activity_date) VALUES ('duplicate',?1,'ja','2026-12-19')", [uid]).unwrap();
    assert!(progress::snapshot(&path, uid, None, end).is_err());
    db.execute(
        "UPDATE learner_profiles SET target_language='xx' WHERE user_id=?1",
        [uid],
    )
    .unwrap();
    assert!(progress::snapshot(&path, uid, None, end + 1).is_err());
}
