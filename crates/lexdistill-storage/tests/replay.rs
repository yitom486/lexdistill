use lexdistill_storage::replay::verify_reviews;
use rusqlite::Connection;

#[test]
fn verifies_only_selected_user_and_rejects_drift_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db");
    assert!(verify_reviews(&path, "u").is_err());
    assert!(!path.exists());
    let db = Connection::open(&path).unwrap();
    db.execute_batch(r#"CREATE TABLE review_schedule_events(id,user_id,algorithm_id,algorithm_version,rating,input_state_json,output_state_json,evaluated_at);
        INSERT INTO review_schedule_events VALUES ('a','u','fsrs','6.0.1','GOOD',
        '{"state":"NEW","stability":0,"difficulty":0,"reps":0,"lapses":0,"dueAt":"2026-01-01T00:00:00.000Z"}',
        '{"state":"LEARNING","stability":2.3065,"difficulty":2.11810397,"reps":1,"lapses":0,"learningSteps":1,"scheduledDays":0,"dueAt":"2026-01-01T00:10:00.000Z","lastReviewedAt":"2026-01-01T00:00:00.000Z"}',
        '2026-01-01T00:00:00.000Z'), ('b','other','bad','0','GOOD','{}','{}','bad');"#).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(verify_reviews(&path, "u").unwrap(), 1);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert!(verify_reviews(&path, "other").is_err());
    for field in [
        "algorithm_version='0'",
        "rating='EASY'",
        "evaluated_at='broken'",
        "output_state_json='{}'",
    ] {
        db.execute_batch(&format!(
            "UPDATE review_schedule_events SET {field} WHERE id='a'"
        ))
        .unwrap();
        assert!(verify_reviews(&path, "u").is_err());
        db.execute_batch("UPDATE review_schedule_events SET algorithm_version='6.0.1',rating='GOOD',evaluated_at='2026-01-01T00:00:00.000Z' WHERE id='a'").unwrap();
    }
}
