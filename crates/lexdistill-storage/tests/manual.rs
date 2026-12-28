use lexdistill_core::fsrs::Rating;
use lexdistill_storage::desktop::{
    self, Error, Review,
    progress::manual::{self, Entry},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{path::PathBuf, process::Command, sync::Barrier};

const USER: &str = "student_web_01";

fn fixture() -> (tempfile::TempDir, PathBuf, Vec<Value>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("native.db");
    let cases = dir.path().join("cases.json");
    assert!(
        Command::new("bun")
            .arg("tests/manual_reference.ts")
            .arg(dir.path().join("reference.db"))
            .arg(&path)
            .arg(&cases)
            .status()
            .unwrap()
            .success()
    );
    let reference = serde_json::from_slice(&std::fs::read(cases).unwrap()).unwrap();
    (dir, path, reference)
}

fn totals(db: &Connection) -> (String, u32, u32, u32, u32) {
    db.query_row("SELECT target_language,total_cards_reviewed,total_quizzes_answered,streak_days,max_streak_days
        FROM learner_profiles WHERE user_id=?1",[USER],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap()
}

#[test]
#[ignore = "compares manual increments against an isolated Gateway database"]
fn manual_matches_gateway_without_scheduling_cards() {
    let (_dir, path, cases) = fixture();
    let db = Connection::open(&path).unwrap();
    for case in cases {
        let input: Entry = serde_json::from_value(case["input"].clone()).unwrap();
        let now = case["now"].as_i64().unwrap();
        let active = totals(&db);
        let saved = manual::record(&path, USER, &input, now).unwrap();
        assert_eq!(serde_json::to_value(saved).unwrap(), case["saved"]);
        assert!(matches!(
            manual::record(&path, USER, &input, now + 1),
            Err(Error::Stale)
        ));
        if case["input"]["language"] != "en" {
            assert_eq!(totals(&db), active);
        }
    }
    assert_eq!(totals(&db), ("en".into(), 4, 4, 1, 2));
    for (lang, minutes) in [("en", 9.25), ("ja", 0.125), ("ko", 0.375)] {
        assert_eq!(db.query_row("SELECT total_study_minutes FROM learner_language_profiles WHERE user_id=?1 AND language=?2",[USER,lang],|r|r.get::<_,f64>(0)).unwrap(), minutes);
    }
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT json_extract(fsrs,'$.reps') FROM flashcards WHERE id='card'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
#[ignore = "checks playback duration, replay protection, and rollback"]
fn listening_requires_a_complete_current_receipt() {
    let (_dir, path, cases) = fixture();
    let db = Connection::open(&path).unwrap();
    let sample = cases
        .iter()
        .find(|v| v["input"]["kind"] == "listening")
        .unwrap();
    let now = sample["now"].as_i64().unwrap();
    let input = sample["input"].clone();
    let submit = |v: Value, ms| {
        let request = serde_json::from_value(v).unwrap();
        manual::record(&path, USER, &request, ms)
    };
    for patch in [
        json!({"userId":"other"}),
        json!({"expectedCount":0}),
        json!({"quizzes":1}),
    ] {
        let mut invalid = input.clone();
        invalid
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(serde_json::from_value::<Entry>(invalid).is_err());
    }
    assert!(submit(input.clone(), now + 86_400_000).is_err());
    for bad in [0, -1, 86_400_001] {
        let mut invalid = input.clone();
        invalid["durationMs"] = json!(bad);
        assert!(submit(invalid, now).is_err());
    }
    let total = || {
        db.query_row(
            "SELECT total_study_minutes FROM learner_profiles WHERE user_id=?1",
            [USER],
            |r| r.get::<_, f64>(0),
        )
        .unwrap()
    };
    db.execute_batch("CREATE TRIGGER fail_time BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(submit(input.clone(), now).is_err());
    assert_eq!(total(), 8.);
    db.execute_batch("DROP TRIGGER fail_time").unwrap();
    let barrier = Barrier::new(2);
    let race = || {
        barrier.wait();
        submit(input.clone(), now).is_ok()
    };
    std::thread::scope(|threads| {
        let other = threads.spawn(race);
        assert_ne!(race(), other.join().unwrap());
    });
    assert_eq!(total(), 8.25);
    assert_eq!(totals(&db), ("en".into(), 0, 0, 0, 0));
}

#[test]
#[ignore = "checks rollback and serializes competing manual and graded activity"]
fn manual_requires_current_day_and_current_count() {
    let (_dir, path, cases) = fixture();
    let db = Connection::open(&path).unwrap();
    let now = cases[0]["now"].as_i64().unwrap();
    let card: Entry = serde_json::from_value(cases[0]["input"].clone()).unwrap();
    let quiz: Entry = serde_json::from_value(cases[1]["input"].clone()).unwrap();
    for patch in [
        json!({"userId":"other"}),
        json!({"kind":"unknown"}),
        json!({"cards":9}),
        json!({"expectedCount":-1}),
    ] {
        let mut input = cases[0]["input"].clone();
        input
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(serde_json::from_value::<Entry>(input).is_err());
    }
    assert!(matches!(
        manual::record(&path, USER, &card, now + 43_200_000),
        Err(Error::Stale)
    ));
    db.execute_batch("CREATE TRIGGER abort_log BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(manual::record(&path, USER, &card, now).is_err());
    db.execute_batch("DROP TRIGGER abort_log").unwrap();
    db.execute("INSERT INTO study_activity_logs(id,user_id,language,activity_date) VALUES ('duplicate',?1,'en','2028-02-28')",[USER]).unwrap();
    assert!(manual::record(&path, USER, &card, now).is_err());
    db.execute("DELETE FROM study_activity_logs WHERE id='duplicate'", [])
        .unwrap();
    assert_eq!(totals(&db), ("en".into(), 0, 0, 0, 0));

    let start = Barrier::new(3);
    let submit = || {
        start.wait();
        manual::record(&path, USER, &quiz, now)
    };
    let (a, b) = std::thread::scope(|scope| {
        let a = scope.spawn(submit);
        let b = scope.spawn(submit);
        start.wait();
        desktop::commit(
            &path,
            &Review {
                user_id: USER.into(),
                card_id: "card".into(),
                rating: Rating::Good,
                expected_due_at: "1970-01-01T00:00:01.000Z".into(),
                expected_reps: 0,
            },
            now,
        )
        .unwrap();
        (a.join().unwrap(), b.join().unwrap())
    });
    assert!(matches!(
        (a, b),
        (Ok(_), Err(Error::Stale)) | (Err(Error::Stale), Ok(_))
    ));
    assert!(matches!(
        manual::record(&path, USER, &card, now),
        Err(Error::Stale)
    ));
    assert_eq!(totals(&db), ("en".into(), 1, 1, 1, 1));
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
