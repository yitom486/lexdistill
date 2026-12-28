use lexdistill_storage::desktop::{cards::Language, progress};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "compare local reports with the Gateway learning snapshot and original rules"]
fn local_analysis_matches_the_gateway() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let result = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("tests/analysis_reference.ts")
            .arg(&path)
            .arg(&result)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(result).unwrap()).unwrap();
    let user = "student_web_01";
    let now = chrono::DateTime::parse_from_rfc3339("2026-12-26T23:59:59.999Z")
        .unwrap()
        .timestamp_millis();
    let read = |lang, ms| {
        serde_json::to_value(progress::analysis(&path, user, lang, ms).unwrap()).unwrap()
    };
    let mut db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let catalog_file = dir.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&catalog_file)
            .status()
            .unwrap()
            .success()
    );
    let catalog = lexdistill_storage::desktop::catalog::Catalog::decode(
        &std::fs::read(catalog_file).unwrap(),
    )
    .unwrap();
    let plan = |operation: &str, lang: Option<&str>, ms| {
        let request = serde_json::from_value(
            serde_json::json!({"operation":operation,"userId":user,"language":lang}),
        )
        .unwrap();
        catalog.study_request(&path, user, request, ms)
    };
    for (i, language) in ["en", "ja", "ko"].into_iter().enumerate() {
        db.execute(
            "UPDATE learner_profiles SET target_language=?1 WHERE user_id=?2",
            (language, user),
        )
        .unwrap();
        let before = version();
        assert_eq!(
            plan("studyPlan", None, now).unwrap(),
            expected["plans"][i]["next"]
        );
        assert_eq!(
            plan("studyPlan", Some(language), now).unwrap(),
            expected["plans"][i]["next"]
        );
        assert_eq!(
            plan("studyProposal", Some("en"), now).unwrap(),
            expected["plans"][0]["proposal"]
        );
        assert_eq!(
            plan("studyProposal", None, now).unwrap(),
            expected["plans"][i]["proposal"]
        );
        assert_eq!(version(), before);
    }
    assert!(plan("studyPlan", Some("en"), now).is_err());
    db.execute(
        "UPDATE learner_profiles SET target_language='en' WHERE user_id=?1",
        [user],
    )
    .unwrap();
    assert_eq!(
        plan("studyPlan", None, now + 1).unwrap()["today"]["day"],
        "2026-12-27"
    );
    let before = version();
    for (i, language) in [Language::En, Language::Ja, Language::Ko]
        .into_iter()
        .enumerate()
    {
        assert_eq!(read(language, now), expected["today"][i]);
        assert_eq!(read(language, now + 1), expected["tomorrow"][i]);
    }
    assert_eq!(
        version(),
        before,
        "reading existing profiles cannot change the database"
    );
    assert!(progress::analysis(&path, "", Language::En, now).is_err());
    let tx = db.transaction().unwrap();
    tx.execute("UPDATE flashcards SET fsrs='{}' WHERE id='later'", [])
        .unwrap();
    assert_eq!(read(Language::En, now), expected["today"][0]);
    tx.commit().unwrap();
    assert!(
        read(Language::En, now)["suggestions"][2]["detail"]
            .as_str()
            .unwrap()
            .contains("204 张")
    );
    db.execute(
        "UPDATE flashcards SET fsrs=json_object('dueAt','invalid') WHERE id='later'",
        [],
    )
    .unwrap();
    assert!(progress::analysis(&path, user, Language::En, now).is_err());
    assert!(plan("studyPlan", None, now).is_err());
    assert_eq!(read(Language::Ko, now), expected["today"][2]);
    db.execute("UPDATE mistakes SET question='bad' WHERE id='m4'", [])
        .unwrap();
    assert_eq!(read(Language::Ja, now), expected["today"][1]);
    db.execute("UPDATE mistakes SET is_resolved=0 WHERE id='m4'", [])
        .unwrap();
    assert!(progress::analysis(&path, user, Language::Ja, now).is_err());
    db.execute(
        "UPDATE skill_metrics SET total_attempts=-1 WHERE skill_id='ko.new'",
        [],
    )
    .unwrap();
    assert!(progress::analysis(&path, user, Language::Ko, now).is_err());
    db.execute("DELETE FROM flashcards", []).unwrap();
    db.execute(
        "UPDATE skill_metrics SET language='en' WHERE skill_id='ko.new'",
        [],
    )
    .unwrap();
    let empty = read(Language::En, now);
    assert_eq!(empty["suggestions"][2]["title"], "错题回炉");
    assert_eq!(
        db.query_row("SELECT count(*) FROM flashcards", [], |r| r
            .get::<_, u32>(0))
            .unwrap(),
        0
    );
    db.execute("INSERT INTO study_activity_logs(id,user_id,language,activity_date) VALUES ('duplicate',?,'en','2026-12-26')",[user]).unwrap();
    assert!(progress::analysis(&path, user, Language::En, now).is_err());
}
