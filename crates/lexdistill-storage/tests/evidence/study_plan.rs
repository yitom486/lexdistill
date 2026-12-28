use super::*;
use lexdistill_storage::desktop::progress::StudyRequest;

#[test]
#[ignore = "compare classified dialogue evidence with the Gateway on three tracks"]
fn classified_practice_groups() {
    let (_dir, path, catalog, expected) = fixture("topics");
    let db = Connection::open(&path).unwrap();
    let read = |lang: &str, owner: &str| {
        let request: StudyRequest = serde_json::from_value(
            json!({"operation":"studyTopics","userId":USER,"language":lang}),
        )
        .unwrap();
        catalog.study_request(&path, owner, request, 0)
    };
    for lang in ["ja", "ko", "en"] {
        db.execute(
            "UPDATE learner_profiles SET target_language=?1 WHERE user_id=?2",
            (lang, USER),
        )
        .unwrap();
        let result = read(lang, USER).unwrap();
        assert_eq!(
            result,
            json!({"operation":"studyTopics","userId":USER,"language":lang,"groups":expected["topics"][lang]})
        );
        assert!(!result.to_string().contains("private"));
    }
    assert!(read("en", "other").is_err());
    assert!(read("ko", USER).is_err());
    db.execute("UPDATE quiz_attempts SET is_correct=0 WHERE id='six'", [])
        .unwrap();
    assert!(read("en", USER).is_err());
}
