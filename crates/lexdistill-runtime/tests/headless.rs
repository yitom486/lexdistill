use lexdistill_runtime::{OWNER, pipe, review};
use lexdistill_storage::desktop::cards::{Language, PageRequest};
use serde_json::json;
use tempfile::tempdir;

#[test]
fn dispatch_round_trip_needs_no_gateway_or_learning_database() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("untouched.db");
    let mut command = json!({"kind":"dispatch","job":"batch","runtimeId":"codex-native",
                             "input":{"bytes":8388609,"images":2}});
    let frame = json!({
        "id": uuid::Uuid::new_v4().to_string(), "expires": lexdistill_runtime::now().unwrap() + 4000,
        "input": {"operation":"studyAgent","userId":OWNER,"query":{
            "action":"runtime", "command":command
        }}
    });
    let reply = pipe::handle(&path, &format!("@review key {frame}"), "key").unwrap();
    let result: serde_json::Value =
        serde_json::from_str(reply.strip_prefix("@review ").unwrap()).unwrap();
    command["transport"] = json!("sdk");
    assert_eq!(result["study"]["data"], command);
    assert!(!path.exists());
}

#[test]
fn coach_queue_round_trip_needs_no_gateway_or_learning_database() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("untouched.db");
    let command = |owner: &str, operation: serde_json::Value| {
        let frame = json!({
            "id": uuid::Uuid::new_v4().to_string(), "expires": lexdistill_runtime::now().unwrap() + 4000,
            "input": {"operation":"studyAgent","userId":OWNER,"query":{
                "action":"conversation", "command":operation,
                "scope":{"id":"thread","userId":owner,"lane":"coach","archived":false,"updatedAt":17}
            }}
        });
        let reply = pipe::handle(&path, &format!("@review key {frame}"), "key").unwrap();
        serde_json::from_str::<serde_json::Value>(reply.strip_prefix("@review ").unwrap()).unwrap()
    };
    let enqueue = json!({"kind":"enqueue","ids":[],"message":"  待发消息  "});
    assert_eq!(command("foreign", enqueue.clone())["error"], "missing");
    let created = command(OWNER, enqueue);
    let entry = &created["study"]["data"]["result"];
    let id = entry["id"].as_str().unwrap();
    assert_eq!(entry["text"], "待发消息");
    assert!(entry["createdAt"].as_i64().unwrap() > 0);
    let ids = json!(["first", id]);
    for kind in ["select", "remove"] {
        let result = command(OWNER, json!({"kind":kind,"ids":ids,"queuedId":id}));
        assert_eq!(
            result["study"]["data"]["result"],
            json!({"kind":kind,"id":id,"index":1})
        );
        assert!(!result.to_string().contains("待发消息"));
    }
    let stale = command(
        OWNER,
        json!({"kind":"select","ids":["first"],"queuedId":id}),
    );
    assert_eq!(stale["error"], "stale");
    assert!(!path.exists());
}

#[test]
#[cfg(feature = "documents")]
fn web_import_accepts_authorized_content_without_fetching_a_url() {
    use lexdistill_runtime::imports::web_article;
    let dir = tempdir().unwrap();
    let path = dir.path().join("books.db");
    review::learning_progress(&path, None).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    assert!(web_article(&path, "example.org", &"文".repeat(179), true, id.clone()).is_err());
    let article = &"文".repeat(180);
    assert!(web_article(&path, "example.org/secret", article, true, id.clone()).is_err());
    let saved = web_article(&path, "example.org", article, true, id).unwrap();
    assert_eq!(saved["userId"], OWNER);
    assert!(saved["data"]["documentId"].is_string());
}

#[test]
fn text_import_retries_do_not_duplicate_or_replace_a_book() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("books.db");
    review::learning_progress(&path, None).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let save = |text: &str| {
        let input = json!({"text":text,"filename":"教材.txt","requestId":id});
        lexdistill_runtime::imports::text(&path, serde_json::from_value(input).unwrap())
    };
    let first = save("A lesson.\n\n次の段落。").unwrap();
    assert_eq!(first["userId"], OWNER);
    let book = first["data"]["documentId"].as_str().unwrap();
    assert_eq!(
        save("A lesson.\n\n次の段落。").unwrap()["data"]["documentId"],
        book
    );
    assert!(save("Different content.").is_err());
    let db =
        rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
    let count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM document_imports WHERE user_id = ?1 AND document_id = ?2",
            [OWNER, book],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn curriculum_practice_and_templates_share_a_store_without_a_webview() {
    use lexdistill_runtime::{card_formats, curriculum, practice};
    let dir = tempdir().unwrap();
    let path = dir.path().join("lessons.db");
    let topics = curriculum::news_topics().unwrap();
    assert!(topics.is_object() || topics.is_array());
    assert!(curriculum::lessons(&path, Language::En).is_err());
    assert!(!path.exists());
    review::learning_progress(&path, None).unwrap();
    let formats = card_formats::card_formats(&path).unwrap();
    assert!(!formats.is_empty());
    for (language, code) in [
        (Language::En, "en"),
        (Language::Ja, "ja"),
        (Language::Ko, "ko"),
    ] {
        let lessons = serde_json::to_value(curriculum::lessons(&path, language).unwrap()).unwrap();
        assert_eq!(lessons["userId"], OWNER);
        assert_eq!(lessons["language"], code);
        assert!(lessons["data"].is_array());
        let queue =
            serde_json::to_value(practice::practice_collections(&path, language).unwrap()).unwrap();
        assert_eq!(queue["userId"], OWNER);
        assert_eq!(queue["language"], code);
        assert!(queue["collections"].is_array());
        assert!(practice::practice_items(&path, language, "missing".into()).is_err());
    }
}

#[test]
fn review_and_skills_share_the_same_local_profile_without_a_shell() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("学习.db");
    let page = review::review_page(
        &path,
        PageRequest {
            language: Language::Ja,
            due_only: false,
            limit: 10,
            offset: 0,
        },
    )
    .unwrap();
    let cards = serde_json::to_value(page).unwrap();
    assert!(cards["total"].as_u64().unwrap() > 0);
    for (lang, code) in [
        (Language::En, "en"),
        (Language::Ja, "ja"),
        (Language::Ko, "ko"),
    ] {
        let radar = serde_json::to_value(review::skill_radar(&path, lang).unwrap()).unwrap();
        assert_eq!(radar["userId"], OWNER);
        assert_eq!(radar["targetLanguage"], code);
    }
    let card = &cards["cards"][0];
    let input = json!({"userId":OWNER, "cardId":card["id"], "rating":"GOOD",
        "expectedDueAt":card["fsrs"]["dueAt"], "expectedReps":card["fsrs"]["reps"]});
    let mut foreign = input.clone();
    foreign["userId"] = json!("another");
    assert!(review::review_grade(&path, serde_json::from_value(foreign).unwrap()).is_err());
    let frame = json!({"id": uuid::Uuid::new_v4().to_string(), "expires":lexdistill_runtime::now().unwrap()+4000, "input":input});
    let line = format!("@review key {frame}");
    assert!(pipe::handle(&path, &line, "other").is_none());
    let reply = pipe::handle(&path, &line, "key").unwrap();
    assert!(reply.contains("\"state\""), "{reply}");
    assert!(review::review_grade(&path, serde_json::from_value(input).unwrap()).is_err());
}
