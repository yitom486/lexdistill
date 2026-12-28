use super::*;

pub(super) fn check(catalog: &Catalog, path: &std::path::Path, db: &Connection) {
    let read = |request| {
        catalog.textbook_read(
            path,
            "student_web_01",
            serde_json::from_value(request).unwrap(),
            0,
        )
    };
    let count = |id: &str| read(json!({"kind":"annotationCount","documentId":id}));
    let page = |before: Value| {
        read(json!({"kind":"annotationPage","documentId":"shared","before":before}))
    };
    assert_eq!(
        count("shared").unwrap(),
        json!({"documentId":"shared","count":1})
    );
    assert!(count(" ").is_err());
    assert!(count("private").is_err());
    assert!(page(json!({"createdAt":"2026","id":" "})).is_err());
    // Equal timestamps, another learner's note and a malformed quote outside the page.
    db.execute_batch(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<60)
        INSERT INTO annotations(id,document_id,user_id,kind,quote,created_at)
        SELECT printf('same-%02d',i),'shared','student_web_01','VOCAB','word','2026-12-15' FROM n;
        UPDATE annotations SET quote=zeroblob(1000000) WHERE id='shared-mine';",
    )
    .unwrap();
    assert_eq!(count("shared").unwrap()["count"], 61);
    let first = page(Value::Null).unwrap();
    assert_eq!(first["before"], Value::Null);
    assert_eq!(first["hasMore"], true);
    assert_eq!(first["annotations"].as_array().unwrap().len(), 30);
    assert_eq!(first["annotations"][0]["id"], "same-60");
    assert_eq!(first["annotations"][29]["id"], "same-31");
    db.execute(
        "INSERT INTO annotations(id,document_id,user_id,kind,quote,created_at)
        VALUES('newer','shared','student_web_01','VOCAB','new','2026-12-16')",
        [],
    )
    .unwrap();
    let cursor = json!({"createdAt":"2026-12-15","id":"same-31"});
    let second = page(cursor.clone()).unwrap();
    assert_eq!(second["before"], cursor);
    assert_eq!(second["annotations"].as_array().unwrap().len(), 30);
    assert_eq!(second["annotations"][0]["id"], "same-30");
    assert_eq!(second["annotations"][29]["id"], "same-01");
    assert_eq!(second["hasMore"], true);
    let last = || page(json!({"createdAt":"2026-12-15","id":"same-01"}));
    assert!(last().is_err());
    db.execute(
        "UPDATE annotations SET quote='repaired' WHERE id='shared-mine'",
        [],
    )
    .unwrap();
    let final_page = last().unwrap();
    assert_eq!(final_page["hasMore"], false);
    assert_eq!(final_page["annotations"].as_array().unwrap().len(), 1);
    assert_eq!(final_page["annotations"][0]["quote"], "repaired");
}
