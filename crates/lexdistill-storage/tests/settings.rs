use lexdistill_storage::desktop::{
    Error, progress,
    progress::settings::{Edit, save},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{path::Path, process::Command};

const OWNER: &str = "student_web_01";
const MS: i64 = 1797681600000;

fn fixture(folder: &Path) -> (std::path::PathBuf, Vec<Value>) {
    let path = folder.join("native.db");
    let cases = folder.join("cases.json");
    assert!(
        Command::new("bun")
            .arg("tests/settings_reference.ts")
            .arg(folder.join("gateway.db"))
            .arg(&path)
            .arg(&cases)
            .status()
            .unwrap()
            .success()
    );
    (
        path,
        serde_json::from_slice(&std::fs::read(cases).unwrap()).unwrap(),
    )
}

fn stored(path: &Path) -> Value {
    serde_json::to_value(progress::snapshot(path, OWNER, None, MS).unwrap()).unwrap()
}

#[test]
#[ignore = "compares native changes with the real Gateway repository"]
fn settings_match_gateway_and_mirror_the_chosen_track() {
    let folder = tempfile::tempdir().unwrap();
    let (path, cases) = fixture(folder.path());
    let conn = Connection::open(&path).unwrap();
    for case in cases {
        let edit: Edit = serde_json::from_value(case["edit"].clone()).unwrap();
        let got = serde_json::to_value(save(&path, OWNER, &edit, MS).unwrap()).unwrap();
        let mut expected = case["saved"].clone();
        expected["profile"]["updatedAt"] = json!("2026-12-19T12:00:00.000Z");
        for field in ["overallProficiency", "retentionRate", "examTargetScore"] {
            if let Some(x) = expected["profile"][field].as_f64() {
                expected["profile"][field] = Value::from(x);
            }
        }
        assert_eq!(got, expected);
        assert_eq!(stored(&path), expected);
        // A retry after losing the reply must not rewrite the timestamp.
        assert_eq!(
            serde_json::to_value(save(&path, OWNER, &edit, MS + 500).unwrap()).unwrap(),
            expected
        );
        let mirrored: bool = conn.query_row(
            "SELECT p.study_goal=l.study_goal AND p.total_cards_reviewed=l.total_cards_reviewed
            AND p.daily_goal_cards=l.daily_goal_cards AND p.word_level_filter_json IS l.word_level_filter_json
            AND p.overall_proficiency=l.overall_proficiency AND p.streak_days=l.streak_days
            FROM learner_profiles p JOIN learner_language_profiles l ON p.user_id=l.user_id AND p.target_language=l.language
            WHERE p.user_id=?1",
            [OWNER], |r|r.get(0),
        ).unwrap();
        assert!(mirrored);
    }
}

#[test]
#[ignore = "uses isolated desktop databases"]
fn stale_or_invalid_settings_cannot_overwrite_counters_or_partially_commit() {
    let folder = tempfile::tempdir().unwrap();
    let (path, cases) = fixture(folder.path());
    let conn = Connection::open(&path).unwrap();
    let first = cases[0]["edit"].clone();
    let before = stored(&path);
    for changes in [
        json!({"studyGoal":"IELTS"}),
        json!({"studyGoal":"UNKNOWN"}),
        json!({"examDate":"2027-02-29"}),
        json!({"examTargetScore":181}),
        json!({"examTargetScore":1.5}),
        json!({"examTargetScore":-1}),
        json!({"studyGoal":"INTEREST_BASIC","examDate":"2027-12-12"}),
        json!({"learnerLevel":"guru"}),
        json!({"dailyGoalQuizzes":101}),
        json!({"dailyGoalCards":0}),
        json!({"dailyGoalNewWords":51}),
        json!({"dailyGoalCards":null}),
        json!({"wordLevelFilter":["N6"]}),
        json!({"displayName":""}),
        json!({"totalCardsReviewed":100}),
        json!({"userId":"another"}),
    ] {
        let mut bad = first.clone();
        bad["changes"] = changes;
        if let Ok(edit) = serde_json::from_value::<Edit>(bad) {
            assert!(save(&path, OWNER, &edit, MS).is_err());
        }
        assert_eq!(before, stored(&path));
    }
    let edit: Edit = serde_json::from_value(first).unwrap();
    conn.execute_batch("CREATE TRIGGER stop_save BEFORE UPDATE ON learner_profiles BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(save(&path, OWNER, &edit, MS).is_err());
    assert_eq!(before, stored(&path));
    conn.execute_batch("DROP TRIGGER stop_save;
        UPDATE learner_language_profiles SET total_cards_reviewed=38, updated_at='later' WHERE language='ja';").unwrap();
    save(&path, OWNER, &edit, MS).unwrap();
    assert_eq!(stored(&path)["profile"]["totalCardsReviewed"], 38);
    let next: Edit = serde_json::from_value(cases[1]["edit"].clone()).unwrap();
    conn.execute(
        "UPDATE learner_language_profiles SET daily_goal_cards=11 WHERE language='ja'",
        [],
    )
    .unwrap();
    assert!(matches!(save(&path, OWNER, &next, MS), Err(Error::Stale)));
    assert!(matches!(save(&path, OWNER, &edit, MS), Err(Error::Stale)));
    assert_eq!(stored(&path)["profile"]["dailyGoalCards"], 11);
}

#[test]
#[ignore = "races two writers against an isolated desktop database"]
fn conflicting_windows_cannot_both_save_the_same_settings() {
    let folder = tempfile::tempdir().unwrap();
    let (path, cases) = fixture(folder.path());
    let start = std::sync::Barrier::new(2);
    let submit = |name: &str| {
        let mut request = cases[0]["edit"].clone();
        request["changes"]["displayName"] = json!(name);
        let edit = serde_json::from_value(request).unwrap();
        start.wait();
        save(&path, OWNER, &edit, MS)
    };
    let (a, b) = std::thread::scope(|scope| {
        let a = scope.spawn(|| submit("Alice"));
        let b = submit("Bob");
        (a.join().unwrap(), b)
    });
    let winner = match (a, b) {
        (Ok(_), Err(Error::Stale)) => "Alice",
        (Err(Error::Stale), Ok(_)) => "Bob",
        _ => panic!("expected exactly one committed edit and one conflict"),
    };
    let result = stored(&path);
    assert_eq!(result["profile"]["displayName"], winner);
    assert_eq!(result["profile"]["totalCardsReviewed"], 37);
    assert_eq!(result["dailyTask"]["cardsReviewedCount"], 6);
}
