use super::*;
use lexdistill_storage::desktop::textbooks::ImportQuery;
use std::path::Path;

pub(super) fn check(catalog: &Catalog, path: &Path, db: &Connection) {
    let user = "student_web_01";
    let read = |q: Value| {
        catalog.textbook_import_read(
            path,
            user,
            serde_json::from_value::<ImportQuery>(q).unwrap(),
            0,
        )
    };
    let position = json!({"operation":"readingPosition","userId":user,"documentId":"book"});
    assert_eq!(
        read(position.clone()).unwrap()["data"]["locator"]["page"],
        4
    );
    let mut foreign = position;
    foreign["userId"] = json!("other");
    assert!(read(foreign).is_err());
    let docs = |limit, offset| {
        read(
            json!({"operation":"studyCatalog","userId":user,"language":"en","limit":limit,"offset":offset}),
        )
    };
    let page = docs(2, 0).unwrap();
    assert_eq!(page["data"]["documents"][0]["id"], "book");
    assert_eq!(page["data"]["documents"][1]["id"], "shared");
    assert_eq!(docs(1, 2).unwrap()["data"]["documents"][0]["id"], "legacy");
    assert!(!page.to_string().contains("chapters"));
    assert!(docs(12, 0).is_err());
    assert!(docs(1, -1).is_err());
    let shared = read(json!({"operation":"studyCatalog","userId":user,"sourceKind":"curriculum_textbook","limit":11,"offset":0})).unwrap();
    assert_eq!(shared["data"]["documents"].as_array().unwrap().len(), 1);
    let slice = |id: &str, language: &str, start, end| {
        read(
            json!({"operation":"studySlice","userId":user,"documentId":id,"language":language,"start":start,"end":end}),
        )
    };
    db.execute(
        "UPDATE documents SET content=?1 WHERE id='shared'",
        [format!("A🙂河{}", "x".repeat(500_000))],
    )
    .unwrap();
    assert_eq!(
        slice("shared", "en", 1, 4).unwrap()["data"]["units"],
        json!([55357, 56898, 27827])
    );
    assert_eq!(
        slice("shared", "en", 1, 2).unwrap()["data"]["units"],
        json!([55357])
    );
    assert!(slice("shared", "ja", 1, 2).is_err());
    assert!(slice("shared", "en", 1, 2002).is_err());
    assert!(slice("private", "en", 0, 1).is_err());
    let notes = |id: &str, offset| {
        read(
            json!({"operation":"studyAnnotations","userId":user,"documentId":id,"language":"en","limit":1,"offset":offset}),
        )
    };
    let first = notes("shared", 0).unwrap();
    assert_eq!(first["data"]["annotations"][0]["id"], "shared-mine");
    assert_eq!(
        notes("shared", 1).unwrap()["data"]["annotations"],
        json!([])
    );
    assert_eq!(
        notes("book", 1).unwrap()["data"]["annotations"][0]["id"],
        "old"
    );
    assert!(notes("private", 0).is_err());
    check_search(catalog, path, db);
    let quiz = |id: &str, count| {
        read(
            json!({"operation":"quizQuestions","userId":user,"documentId":id,"chapterId":"second","count":count}),
        )
    };
    let questions = quiz("book", 1).unwrap();
    assert_eq!(questions["data"]["questions"].as_array().unwrap().len(), 1);
    assert_eq!(questions["data"]["questions"][0]["correctAnswer"], "river");
    assert!(quiz("book", 21).is_err());
    assert!(quiz("private", 1).is_err());
    assert_eq!(quiz("shared", 2).unwrap()["data"]["questions"], json!([]));
    assert_eq!(
        db.query_row("SELECT count(*) FROM practice_collections", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

fn check_search(catalog: &Catalog, source: &Path, db: &Connection) {
    // Each host request opens an independent reader. Commit the edits in a private copy.
    let path = source.with_file_name("study-search.db");
    db.execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    let db = Connection::open(&path).unwrap();
    let user = "student_web_01";
    let read = |q: Value| {
        catalog.textbook_import_read(
            &path,
            user,
            serde_json::from_value::<ImportQuery>(q).unwrap(),
            0,
        )
    };
    let search = |mode: &str, query: &str, filter: Value| {
        read(json!({
          "operation":"studySearch","mode":mode,"query":query,"filter":filter,"userId":user
        }))
    };
    let en = json!({"language":"en","limit":11,"offset":0});
    let book = json!({"language":"en","documentId":"book","limit":1,"offset":0});
    let found = search("search", "HELLO", book.clone()).unwrap();
    assert_eq!(found["data"]["rows"][0]["kind"], "article");
    assert_eq!(found["data"]["rows"][0]["chapterId"], "second");
    assert_eq!(found["data"]["rows"][0]["excerpt"], "A: Hello\nB: Hi");
    assert_eq!(
        search("exact", "HELLO", book.clone()).unwrap()["data"]["rows"],
        json!([])
    );
    assert_eq!(
        search("exact", "Hello", book.clone()).unwrap()["data"]["rows"],
        found["data"]["rows"]
    );
    assert!(search("exact", "Hello", en.clone()).is_err());
    assert!(search("search", &"🙂".repeat(51), en.clone()).is_err());
    assert!(
        search(
            "search",
            "river",
            json!({"language":"en","limit":12,"offset":0})
        )
        .is_err()
    );
    assert!(
        serde_json::from_value::<ImportQuery>(json!({"operation":"studySearch","userId":user,
        "mode":"search","query":"river","filter":{"limit":3,"offset":0}}))
        .is_err()
    );
    assert!(search("windows", "", en.clone()).is_err());
    let rows = search("search", "waterway", en.clone()).unwrap();
    assert_eq!(
        rows["data"]["rows"],
        json!([]),
        "exercise answers and prompts must stay out of sources"
    );

    let long = format!("{}100%_🙂河{}", "字".repeat(401), "x".repeat(850));
    db.execute(
        "UPDATE documents SET content=?1 WHERE id in ('private','shared')",
        [long],
    )
    .unwrap();
    let literal = search("search", "%_", en.clone()).unwrap();
    assert_eq!(literal["data"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(literal["data"]["rows"][0]["ref"], "shared");
    assert_eq!(
        literal["data"]["rows"][0]["excerpt"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        540
    );
    let w = search(
        "windows",
        "%_",
        json!({"language":"en","limit":8,"offset":0}),
    )
    .unwrap();
    let row = &w["data"]["rows"][0];
    assert_eq!(row["clippedStart"], true);
    assert_eq!(row["clippedEnd"], true);
    assert_eq!(row["excerpt"].as_str().unwrap().chars().count(), 1080);
    for (key, value) in [
        ("language", "ja"),
        ("documentId", "private"),
        ("sourceKind", "user_import"),
    ] {
        let mut filter = en.clone();
        filter[key] = json!(value);
        assert_eq!(
            search("search", "%_", filter).unwrap()["data"]["rows"],
            json!([])
        );
    }
    db.execute(
        "UPDATE textbook_knowledge SET title='river' WHERE document_id='book'",
        [],
    )
    .unwrap();
    let discover = search("discover", "past", en.clone()).unwrap();
    let point = &discover["data"]["rows"][0];
    assert_eq!(point["examples"][0]["quote"], "The river is calm.");
    assert_eq!(point["examples"].as_array().unwrap().len(), 1);
    let page = search("search", "river", book.clone()).unwrap();
    assert_eq!(page["data"]["rows"][0]["kind"], "knowledge");
    let next = search(
        "search",
        "river",
        json!({"language":"en","documentId":"book","limit":1,"offset":1}),
    )
    .unwrap();
    assert_eq!(next["data"]["rows"][0]["kind"], "sentence");
    db.execute(
        "UPDATE textbook_sentences SET chapter_id='first' WHERE document_id='book'",
        [],
    )
    .unwrap();
    assert_eq!(
        search("discover", "river", en.clone()).unwrap()["data"]["rows"][0]["examples"],
        json!([])
    );
}
