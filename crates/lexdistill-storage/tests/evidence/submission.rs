use super::*;
use lexdistill_storage::desktop::evidence::{AssessmentRead::*, AssessmentWrite::*};

fn rows(db: &Connection, sql: &str) -> Vec<Vec<rusqlite::types::Value>> {
    let mut statement = db.prepare(sql).unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| (0..columns).map(|i| row.get(i)).collect())
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

const ACTIVITY: &str =
    "SELECT language,activity_date,quizzes_count,cards_reviewed_count,reading_count,
    intensity_level,is_goal_completed,is_overtime_burst,completed_at IS NOT NULL
    FROM study_activity_logs ORDER BY language,activity_date";
const TRACKS: &str =
    "SELECT language,total_quizzes_answered,streak_days,max_streak_days,last_active_date
    FROM learner_language_profiles ORDER BY language";

fn submit(case: &Value) -> lexdistill_storage::desktop::evidence::AssessmentWrite {
    Submit {
        id: case["paper"]["id"].as_str().unwrap().into(),
        input: case["input"].clone(),
    }
}

#[test]
#[ignore = "compare weighted marks, reading checks, counters and cross-day retries to Gateway"]
fn gateway_scores() {
    let (dir, gateway_path, c, e) = fixture("submission");
    let path = dir.path().join("expected.json.before");
    for case in e["expected"].as_array().unwrap() {
        let p = &case["paper"];
        let lang: Language = serde_json::from_value(p["language"].clone()).unwrap();
        let ms = case["ms"].as_i64().unwrap();
        for at in [ms, ms + 86400000] {
            let result = c
                .assessment_write(&path, USER, lang, submit(case), at)
                .unwrap();
            assert_eq!(&result, p);
        }
        assert_eq!(
            c.assessment_read(
                &path,
                USER,
                lang,
                Paper {
                    id: p["id"].as_str().unwrap().into()
                },
                ms
            )
            .unwrap(),
            *p
        );
    }
    let db = Connection::open(path).unwrap();
    let gateway = Connection::open(gateway_path).unwrap();
    for sql in [ACTIVITY, TRACKS] {
        assert_eq!(rows(&db, sql), rows(&gateway, sql));
    }
    assert_eq!(
        db.query_row(
            "SELECT total_quizzes_answered FROM learner_profiles WHERE user_id=?1",
            [USER],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        5
    );
    for table in ["quiz_attempts", "skill_metrics"] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, u32>(0))
                .unwrap(),
            0
        );
    }
}

#[test]
#[ignore = "last-write failure must roll back the paper, totals and streak"]
fn atomic_submit() {
    let (dir, _, c, e) = fixture("submission");
    let path = dir.path().join("expected.json.before");
    let case = &e["expected"][0];
    let id = case["paper"]["id"].as_str().unwrap().to_string();
    let ms = case["ms"].as_i64().unwrap();
    let write = |input| {
        c.assessment_write(
            &path,
            USER,
            Language::En,
            Submit {
                id: id.clone(),
                input,
            },
            ms,
        )
    };
    let read = || {
        c.assessment_read(&path, USER, Language::En, Paper { id: id.clone() }, ms)
            .unwrap()
    };
    let before = read();
    for (key, value) in [
        ("revision", json!(0)),
        ("assistance", json!("unknown")),
        ("answers", json!(["A"])),
        ("answers", json!(["C", "lives"])),
        ("answers", json!(["A", ""])),
        ("answers", json!(["A", "😀".repeat(251)])),
        ("results", json!([true, true])),
    ] {
        let mut bad = case["input"].clone();
        bad[key] = value;
        assert!(write(bad).is_err());
    }
    for (user, lang) in [("other", Language::En), (USER, Language::Ja)] {
        assert!(
            c.assessment_write(&path, user, lang, submit(case), ms)
                .is_err()
        );
    }
    let db = Connection::open(&path).unwrap();
    let totals = rows(&db, TRACKS);
    let logs = rows(&db, ACTIVITY);
    db.execute_batch("CREATE TRIGGER interrupt_count BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(write(case["input"].clone()).is_err());
    assert_eq!(read(), before);
    assert_eq!(rows(&db, TRACKS), totals);
    assert_eq!(rows(&db, ACTIVITY), logs);
    assert_eq!(
        db.query_row(
            "SELECT total_quizzes_answered FROM learner_profiles WHERE user_id=?1",
            [USER],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER interrupt_count").unwrap();
    let run = || write(case["input"].clone()).unwrap();
    let (a, b) = std::thread::scope(|s| {
        let other = s.spawn(run);
        (run(), other.join().unwrap())
    });
    assert_eq!(a, b);
    assert_eq!(a["score"], json!({"earned":7,"possible":10}));
    assert_eq!(
        db.query_row(
            "SELECT quizzes_count FROM study_activity_logs WHERE language='en'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        2
    );
    let mut changed = case["input"].clone();
    changed["answers"][0] = json!("A");
    assert!(write(changed).is_err());
    assert!(
        c.assessment_write(
            &path,
            USER,
            Language::En,
            Draft {
                id: id.clone(),
                input: case["input"].clone()
            },
            ms
        )
        .is_err()
    );
    assert_eq!(read(), a);
}
