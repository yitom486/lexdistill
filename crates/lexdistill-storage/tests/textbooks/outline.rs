use super::*;
use lexdistill_storage::desktop::textbooks::Outline;
const USER: &str = "student_web_01";

#[test]
#[ignore = "checks saved outlines against Gateway SQLite, including remapped parents and recovery"]
fn save_outline() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let path = root.join("learn.db");
    let file = root.join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/textbooks_outline.ts")
            .arg(root)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let cases: Vec<Value> =
        serde_json::from_slice(&fs::read(root.join("expected.json")).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let snapshot = |id: &str| {
        db.query_row(
            "SELECT chapters_json,updated_at FROM documents WHERE id=?1",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .unwrap()
    };
    let save = |input: &Value, hash: &str, id: &str, ms| {
        let mut request: Outline = serde_json::from_value(input.clone()).unwrap();
        if let Some(doc) = input["documentId"].as_str() {
            request.expected_updated_at = db
                .query_row("SELECT updated_at FROM documents WHERE id=?1", [doc], |r| {
                    r.get(0)
                })
                .ok();
        }
        catalog.save_outline(&path, USER, hash, id, &request, ms)
    };
    for case in &cases {
        let id = case["receipt"]["documentId"].as_str().unwrap();
        let hash = case["hash"].as_str().unwrap();
        let actual = save(&case["request"], hash, id, 1000).unwrap();
        assert_eq!(actual, case["receipt"]);
        let log = root.join("timeline.db");
        let trace = case["request"]["traceId"].as_str().unwrap();
        for _ in 0..2 {
            catalog
                .record_outline(&log, USER, trace, &actual, 2000)
                .unwrap();
        }
        let telemetry = Connection::open(&log).unwrap();
        let (n, detail): (i64, String) = telemetry
            .query_row(
                "SELECT count(*),detail_json FROM otel_timeline_events
             WHERE user_id=?1 AND document_id=?2 AND trace_id=?3 AND name='confirmed_saved'",
                rusqlite::params![USER, id, trace],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(n, 1);
        assert_eq!(
            serde_json::from_str::<Value>(&detail).unwrap(),
            case["detail"]
        );
        assert!(
            catalog
                .record_outline(&root.join("missing.db"), USER, trace, &actual, 2000)
                .is_err()
        );
        assert!(!root.join("missing.db").exists());
        let first = snapshot(id);
        assert_eq!(
            serde_json::from_str::<Value>(&first.0).unwrap(),
            case["manifest"]
        );
        for key in ["request", "retry"] {
            assert_eq!(
                save(&case[key], hash, "other-generated", 2000).unwrap(),
                actual
            );
            assert_eq!(snapshot(id), first);
        }
        assert_eq!(
            catalog.inspect_textbook(&path, USER, hash).unwrap()["matchedDocument"]["documentId"],
            id
        );
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM documents WHERE user_id=?1",
            [USER],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    let case = &cases[0];
    let hash = case["hash"].as_str().unwrap();
    let id = case["receipt"]["documentId"].as_str().unwrap();
    let mut update = case["retry"].clone();
    update["title"] = json!("New name");
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].status','ready') WHERE id=?1",[id]).unwrap();
    let mut missing = update.clone();
    missing["tocEntries"] =
        json!([{"id":"new","title":"Replacement","level":"lesson","startPage":1}]);
    let before = snapshot(id);
    assert!(save(&missing, hash, "unused", 3000).is_err());
    assert_eq!(snapshot(id), before);
    assert_eq!(
        save(&update, hash, "unused", 3000).unwrap()["title"],
        "New name"
    );
    assert_eq!(
        serde_json::from_str::<Value>(&snapshot(id).0).unwrap()[0]["status"],
        "ready"
    );
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].status','pending') WHERE id=?1",[id]).unwrap();
    db.execute("INSERT INTO textbook_materials(document_id,chapter_id,text,updated_at) VALUES(?1,'l1','already saved','now')",[id]).unwrap();
    assert!(save(&missing, hash, "unused", 4000).is_err());
    let before = snapshot(id);
    for (field, value) in [
        ("language", json!("ko")),
        ("documentId", json!("other")),
        ("title", json!("  ")),
    ] {
        let mut bad = update.clone();
        bad[field] = value;
        assert!(save(&bad, hash, "ignored", 4000).is_err());
    }
    assert!(save(&update, &"b".repeat(64), "unused", 4000).is_err());
    for (field, value) in [
        ("parentId", json!("again-s")),
        ("parentId", json!("missing")),
        ("startPage", json!(0)),
        ("endPage", json!(1)),
        ("id", json!("again-ch")),
    ] {
        let mut bad = update.clone();
        bad["tocEntries"][2][field] = value;
        assert!(save(&bad, hash, "unused", 4000).is_err(), "{field}");
    }
    let mut reverse = update.clone();
    reverse["tocEntries"][5]["startPage"] = json!(1);
    assert!(save(&reverse, hash, "unused", 4000).is_err());
    assert_eq!(snapshot(id), before);
    db.execute_batch("CREATE TRIGGER refuse_outline AFTER UPDATE ON documents BEGIN SELECT RAISE(ABORT,'disk full'); END;").unwrap();
    update["title"] = json!("Retry after failure");
    assert!(save(&update, hash, "unused", 5000).is_err());
    assert_eq!(snapshot(id), before);
    db.execute_batch("DROP TRIGGER refuse_outline").unwrap();
    assert!(save(&update, hash, "unused", 5000).is_ok());
    assert_eq!(
        db.query_row(
            "SELECT text FROM textbook_materials WHERE document_id=?1",
            [id],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "already saved"
    );
    let before = snapshot(id);
    let foreign: Outline = serde_json::from_value(update.clone()).unwrap();
    assert!(
        catalog
            .save_outline(&path, "another", hash, "another-id", &foreign, 6000)
            .is_err()
    );
    db.execute(
        "UPDATE documents SET source_kind='curriculum_textbook' WHERE id=?1",
        [id],
    )
    .unwrap();
    assert!(save(&update, hash, "unused", 6000).is_err());
    db.execute(
        "UPDATE documents SET source_kind='user_import' WHERE id=?1",
        [id],
    )
    .unwrap();
    db.execute("INSERT INTO document_imports(id,user_id,document_id,source_kind,filename,status,created_at,updated_at) VALUES ('task',?1,?2,'pdf','fixture.pdf','processing','now','now')",rusqlite::params![USER,id]).unwrap();
    db.execute("INSERT INTO textbook_chapter_requests(document_id,chapter_id,task_id,input_version,state,attempts,updated_at) VALUES(?1,'l1','task','v1','pending',1,'now')",[id]).unwrap();
    update["title"] = json!("Pending request");
    assert!(save(&update, hash, "unused", 6000).is_err());
    assert_eq!(snapshot(id), before);
    db.execute(
        "UPDATE textbook_chapter_requests SET state='abandoned' WHERE document_id=?1",
        [id],
    )
    .unwrap();
    // Someone else confirmed the same PDF after this window inspected it as new.
    assert!(save(&case["request"], hash, "unused", 6000).is_err());
    assert_eq!(snapshot(id), before);
    let mut expired: Outline = serde_json::from_value(update.clone()).unwrap();
    expired.expected_updated_at = Some("older inspection".to_string());
    assert!(
        catalog
            .save_outline(&path, USER, hash, "unused", &expired, 6000)
            .is_err()
    );
    assert_eq!(snapshot(id), before);
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}
