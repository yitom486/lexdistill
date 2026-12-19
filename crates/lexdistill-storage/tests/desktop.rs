use lexdistill_core::fsrs::Rating;
use lexdistill_storage::desktop::{self, Error, Review};
use rusqlite::Connection;
use std::process::Command;

fn grade(language: &str) -> Review {
    Review {
        user_id: "rc3".into(),
        card_id: format!("card-{language}"),
        rating: Rating::Good,
        expected_due_at: "1970-01-01T00:00:01.000Z".into(),
        expected_reps: 0,
    }
}

fn rows(db: &Connection, sql: &str) -> Vec<serde_json::Value> {
    let mut stmt = db.prepare(sql).unwrap();
    stmt.query_map([], |row| {
        Ok(serde_json::from_str(&row.get::<_, String>(0)?).unwrap())
    })
    .unwrap()
    .collect::<Result<_, _>>()
    .unwrap()
}

#[test]
#[ignore = "requires the frozen Gateway workspace"]
fn gateway_and_native_commit_the_same_review_and_activity() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("临时学习.db");
    let reference = dir.path().join("gateway.db");
    assert!(
        Command::new("bun")
            .arg("tests/desktop_fixture.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let db = Connection::open(&path).unwrap();
    let oracle = Connection::open(reference).unwrap();
    let when: String = oracle
        .query_row(
            "SELECT evaluated_at FROM review_schedule_events WHERE user_id='rc3' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let ms = chrono::DateTime::parse_from_rfc3339(&when)
        .unwrap()
        .timestamp_millis();
    let mut foreign = grade("en");
    foreign.user_id = "unknown".into();
    assert!(matches!(
        desktop::commit(&path, &foreign, ms),
        Err(Error::NotFound)
    ));
    for table in [
        "review_schedule_events",
        "study_activity_logs",
        "learner_language_profiles",
        "learner_profiles",
    ] {
        let operation = if table == "review_schedule_events" {
            "INSERT"
        } else {
            "UPDATE"
        };
        db.execute_batch(&format!("CREATE TRIGGER fail BEFORE {operation} ON {table} BEGIN SELECT RAISE(ABORT,'fail'); END")).unwrap();
        assert!(desktop::commit(&path, &grade("en"), ms).is_err());
        db.execute_batch("DROP TRIGGER fail").unwrap();
        for sql in [
            "SELECT count(*) FROM review_schedule_events WHERE user_id='rc3'",
            "SELECT json_extract(fsrs,'$.reps') FROM flashcards WHERE id='card-en'",
            "SELECT cards_reviewed_count FROM study_activity_logs WHERE user_id='rc3'",
            "SELECT total_cards_reviewed FROM learner_profiles WHERE user_id='rc3'",
            "SELECT total_cards_reviewed FROM learner_language_profiles WHERE user_id='rc3' AND language='en'",
        ] {
            assert_eq!(
                db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap(),
                0,
                "{table} {sql}"
            );
        }
    }
    for lang in ["en", "ja", "ko"] {
        desktop::commit(&path, &grade(lang), ms).unwrap();
        assert!(matches!(
            desktop::commit(&path, &grade(lang), ms + 1),
            Err(Error::Stale)
        ));
    }
    for sql in [
        "SELECT fsrs FROM flashcards WHERE user_id='rc3' ORDER BY id",
        "SELECT json_array(id,language,algorithm_id,algorithm_version,rating,json(input_state_json),json(output_state_json),evaluated_at) FROM review_schedule_events WHERE user_id='rc3' ORDER BY id",
        "SELECT json_array(language,activity_date,quizzes_count,cards_reviewed_count,reading_count,is_goal_completed,intensity_level,is_overtime_burst,completed_at IS NOT NULL) FROM study_activity_logs WHERE user_id='rc3' ORDER BY language",
        "SELECT json_array(language,study_goal,learner_level,overall_level,streak_days,max_streak_days,last_active_date,total_cards_reviewed,total_quizzes_answered) FROM learner_language_profiles WHERE user_id='rc3' ORDER BY language",
        "SELECT json_array(target_language,streak_days,max_streak_days,last_active_date,total_cards_reviewed,total_quizzes_answered,daily_goal_cards) FROM learner_profiles WHERE user_id='rc3'",
    ] {
        assert_eq!(rows(&db, sql), rows(&oracle, sql), "{sql}");
    }
    assert_eq!(
        lexdistill_storage::replay::verify_reviews(&path, "rc3").unwrap(),
        3
    );
    let previous = rows(
        &db,
        "SELECT json_array(completed_at) FROM study_activity_logs WHERE user_id='rc3' AND language='en'",
    );
    let current = || {
        let (expected_due_at,expected_reps) = db.query_row(
            "SELECT json_extract(fsrs,'$.dueAt'),json_extract(fsrs,'$.reps') FROM flashcards WHERE id='card-en'",
            [], |r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        Review {
            expected_due_at,
            expected_reps,
            ..grade("en")
        }
    };
    let version = current();
    let mut wrong_revision = current();
    wrong_revision.expected_reps = 0;
    assert!(matches!(
        desktop::commit(&path, &wrong_revision, ms + 1),
        Err(Error::Stale)
    ));
    // Two independent writers racing with the same card version must only count once.
    std::thread::scope(|scope| {
        let run = || desktop::commit(&path, &version, ms + 1);
        let first = scope.spawn(run);
        let second = scope.spawn(run);
        let results = [first.join().unwrap(), second.join().unwrap()];
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .filter(|r| matches!(r, Err(Error::Stale)))
                .count(),
            1
        );
    });
    assert_eq!(
        rows(
            &db,
            "SELECT json_array(completed_at) FROM study_activity_logs WHERE user_id='rc3' AND language='en'"
        ),
        previous
    );
    assert_eq!(
        rows(
            &db,
            "SELECT json_array(cards_reviewed_count,intensity_level,is_overtime_burst) FROM study_activity_logs WHERE user_id='rc3' AND language='en'"
        ),
        [serde_json::json!([2, 4, 1])]
    );
    assert_eq!(
        rows(
            &db,
            "SELECT json_array(streak_days,max_streak_days,total_cards_reviewed) FROM learner_profiles WHERE user_id='rc3'"
        ),
        [serde_json::json!([4, 4, 2])]
    );
    // New UTC day after a gap: meet both targets, reset only the current streak.
    let later = ms + 3 * 86_400_000;
    db.execute(
        "INSERT INTO study_activity_logs (id,user_id,activity_date,language,quizzes_count)
        VALUES ('later','rc3',date(?1/1000,'unixepoch'),'en',1)",
        [later],
    )
    .unwrap();
    desktop::commit(&path, &current(), later).unwrap();
    assert_eq!(
        rows(
            &db,
            "SELECT json_array(streak_days,max_streak_days,total_cards_reviewed) FROM learner_profiles WHERE user_id='rc3'"
        ),
        [serde_json::json!([1, 4, 3])]
    );
}
