use super::{Catalog, Command, Connection, fs};
use std::path::Path;

pub(super) fn compare(db: &Connection, expected: &Path) {
    db.execute(
        "ATTACH DATABASE ? AS reference",
        [expected.to_str().unwrap()],
    )
    .unwrap();
    for (table, fields) in [
        ("bank_submissions", "*"),
        ("quiz_attempts", "*"),
        ("skill_metrics", "*"),
        (
            "mistakes",
            "user_id,language,question_id,question,last_user_submission,last_grading,recorded_at,retry_count,consecutive_correct,is_resolved",
        ),
        (
            "study_activity_logs",
            "user_id,language,activity_date,quizzes_count,is_goal_completed,intensity_level,is_overtime_burst,completed_at",
        ),
        (
            "learner_profiles",
            "user_id,target_language,total_quizzes_answered,streak_days,max_streak_days,last_active_date",
        ),
        (
            "learner_language_profiles",
            "user_id,language,total_quizzes_answered,streak_days,max_streak_days,last_active_date",
        ),
    ] {
        for (a, b) in [("main", "reference"), ("reference", "main")] {
            let sql =
                format!("SELECT {fields} FROM {a}.{table} EXCEPT SELECT {fields} FROM {b}.{table}");
            assert!(
                !db.prepare(&sql).unwrap().exists([]).unwrap(),
                "{table}: {a}"
            );
        }
    }
    db.execute_batch("DETACH DATABASE reference").unwrap();
}

pub(super) fn answer_fixture(reference: &str) -> (tempfile::TempDir, Catalog) {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let file = dir.join("catalog.json");
    for (script, output) in [
        (
            "../../apps/desktop/scripts/review-catalog.ts",
            file.as_path(),
        ),
        (reference, dir),
    ] {
        assert!(
            Command::new("bun")
                .arg(script)
                .arg(output)
                .status()
                .unwrap()
                .success()
        );
    }
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    (temp, catalog)
}
