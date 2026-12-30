use lexdistill_runtime::{OWNER, pipe, review};
use lexdistill_storage::desktop::cards::{Language, PageRequest};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::tempdir;

fn next(language: Language) -> PageRequest {
    PageRequest {
        language,
        due_only: true,
        limit: 1,
        offset: 0,
    }
}

fn rating(card: &Value) -> Value {
    json!({"userId":OWNER, "cardId":card["id"], "rating":"GOOD",
           "expectedDueAt":card["fsrs"]["dueAt"], "expectedReps":card["fsrs"]["reps"]})
}

fn pipe_grade(path: &std::path::Path, input: Value) -> Value {
    let frame = json!({"id":uuid::Uuid::new_v4().to_string(),"expires":lexdistill_runtime::now().unwrap()+4000,"input":input});
    let reply = pipe::handle(path, &format!("@review key {frame}"), "key").unwrap();
    serde_json::from_str(reply.strip_prefix("@review ").unwrap()).unwrap()
}

#[test]
fn grading_frame_cannot_select_another_profile() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.db");
    let page = review::review_page(&path, next(Language::En)).unwrap();
    let mut input = rating(&json!(page.cards[0]));
    input["userId"] = json!("other");
    let db = Connection::open(&path).unwrap();
    db.execute(
        "UPDATE flashcards SET user_id='other' WHERE id=?1",
        [&page.cards[0].id],
    )
    .unwrap();
    let reply = pipe_grade(&path, input);
    assert_eq!(reply["error"], "invalid", "{reply}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |r| r
            .get::<_, i32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn review_rechecks_replaced_store_before_reading_or_grading() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("review.db");
    let page = review::review_page(&path, next(Language::En)).unwrap();
    let input = rating(&json!(page.cards[0]));
    std::fs::rename(&path, dir.path().join("original.db")).unwrap();
    std::fs::copy(dir.path().join("original.db"), &path).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute(
        "UPDATE schema_migrations SET name='unknown' WHERE version=1",
        [],
    )
    .unwrap();
    assert!(matches!(review::review_page(&path,next(Language::En)),Err(e) if e.contains("版本")));
    assert!(
        matches!(review::review_grade(&path,serde_json::from_value(input.clone()).unwrap()),Err(e) if e.contains("版本"))
    );
    let message = pipe_grade(&path, input);
    assert_eq!(message["error"], "database", "{message}");
    assert_eq!(
        db.query_row("SELECT count(*) FROM review_schedule_events", [], |row| row
            .get::<_, i32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn review_reseeds_only_the_requested_empty_track() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("seed.db");
    let read = |lang| review::review_page(&path, next(lang)).unwrap();
    let english = read(Language::En);
    assert!(english.total > 0);
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "DELETE FROM flashcards WHERE language='ja';
    UPDATE flashcards SET id='foreign-'||id,user_id='other' WHERE language='en';",
    )
    .unwrap();
    assert_eq!(read(Language::Ko).total, 0);
    for _ in 0..2 {
        let page = read(Language::En);
        assert_eq!(page.total, english.total);
        assert_eq!(page.cards[0].id, english.cards[0].id);
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE language='ja'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE user_id='other'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        english.total
    );
    assert!(read(Language::Ja).total > 0);
}

#[test]
fn learning_reads_and_writes_share_the_profile_and_reject_stale_updates() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("learning.db");
    let lang = Language::En;
    assert!(review::dictionary_history(&path, lang, 10).is_err());
    assert!(review::encountered_terms(&path, lang, 10).is_err());
    assert!(review::activity_history(&path, lang, 1).is_err());
    assert!(!path.exists());
    let initial = json!(review::learning_progress(&path, Some(lang)).unwrap());
    let mut expected = initial["profile"].clone();
    expected.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "targetLanguage"
                | "displayName"
                | "studyGoal"
                | "conversationGoal"
                | "examTargetScore"
                | "examDate"
                | "learnerLevel"
                | "dailyGoalQuizzes"
                | "dailyGoalCards"
                | "dailyGoalNewWords"
                | "wordLevelFilter"
        )
    });
    let quota = expected["dailyGoalCards"].as_u64().unwrap() + 1;
    let save = |n: u64| {
        review::save_profile(
            &path,
            serde_json::from_value(json!({
                "activeLanguage":"en","expected":expected,"changes":{"dailyGoalCards":n}
            }))
            .unwrap(),
        )
    };
    assert_eq!(
        json!(save(quota).unwrap())["profile"]["dailyGoalCards"],
        quota
    );
    assert!(save(quota + 1).is_err());
    let entry = json!({
        "language":"en", "date":initial["dailyTask"]["activityDate"],
        "kind":"quizzes", "expectedCount":0
    });
    let record = || review::record_activity(&path, serde_json::from_value(entry.clone()).unwrap());
    record().unwrap();
    assert!(record().is_err());
    let page = review::review_page(&path, next(lang)).unwrap();
    let input = rating(&json!(page.cards[0]));
    let grade = || review::review_grade(&path, serde_json::from_value(input.clone()).unwrap());
    grade().unwrap();
    assert!(grade().is_err());
    let history = json!(review::activity_history(&path, lang, 1).unwrap());
    assert_eq!(history[0]["quizzesCount"], 1);
    assert_eq!(history[0]["cardsReviewedCount"], 1);
    assert_eq!(history[0]["dailyGoalCards"], quota);
    review::learning_analysis(&path, lang).unwrap();
    review::skill_radar(&path, lang).unwrap();
    review::dictionary_history(&path, lang, 10).unwrap();
    review::encountered_terms(&path, lang, 10).unwrap();
}
