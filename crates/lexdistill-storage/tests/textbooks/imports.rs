use super::*;
const USER: &str = "student_web_01";

#[test]
#[ignore = "uses the Gateway telemetry store and chapter request repository"]
fn import_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let log = dir.path().join("study.db.timeline");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("expected.json");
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
            .arg("tests/textbooks_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    let read =
        |q: Value| catalog.import_history(&path, &log, USER, serde_json::from_value(q).unwrap());
    let events = |after: i64, through: Option<i64>| {
        read(json!({"kind":"events","traceId":"trace-a","after":after,"through":through}))
    };
    let detail = |id| read(json!({"kind":"detail","traceId":"trace-a","sequence":id}));
    let book = |id: &str, before: Option<i64>| {
        read(json!({"kind":"history","documentId":id,"before":before}))
    };
    let pending = |id: &str| {
        catalog.textbook_read(
            &path,
            USER,
            serde_json::from_value(json!({"kind":"pending","documentId":id})).unwrap(),
            0,
        )
    };

    let first = events(0, None).unwrap();
    assert_eq!(first["page"], expected["monitor"]["firstPage"]);
    assert!(!first.to_string().contains("The full prompt"));
    assert_eq!(detail(2).unwrap(), expected["monitor"]["detail"]);
    for seq in [0, 1, 3, 4, 999] {
        assert!(detail(seq).is_err());
    }
    assert!(events(-1, None).is_err());
    assert!(events(42, Some(41)).is_err());
    let after = first["page"]["cursor"].as_i64().unwrap();
    let through = first["through"].as_i64().unwrap();
    let telemetry = Connection::open(&log).unwrap();
    let plan: String = telemetry
        .query_row(
            "EXPLAIN QUERY PLAN SELECT name,sequence FROM otel_timeline_events
         WHERE user_id=?1 AND document_id=?2 AND sequence<?3 ORDER BY sequence DESC LIMIT 31",
            rusqlite::params![USER, "book", through],
            |r| r.get(3),
        )
        .unwrap();
    assert!(plan.contains("idx_otel_timeline_events_document"), "{plan}");
    telemetry.execute("INSERT INTO otel_timeline_events(user_id,trace_id,document_id,category,name,occurred_at,detail_json)
       VALUES (?,'trace-a','book','task','ended','2026-12-21T02:02:00.000Z','null')",[USER]).unwrap();
    assert_eq!(
        events(after, Some(through)).unwrap()["page"],
        expected["monitor"]["secondPage"]
    );
    assert_eq!(
        events(through, None).unwrap()["page"]["events"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        events(through + 1, None).unwrap()["page"],
        json!({"events":[],"cursor":through+1})
    );
    assert!(book("private", None).is_err());
    assert!(book("shared", None).is_err());
    let mut before = None;
    let mut seen = vec![];
    loop {
        let page = book("book", before).unwrap();
        let rows = page["events"].as_array().unwrap();
        assert!(rows.len() <= 30);
        for row in rows {
            assert!(
                row.get("detail").is_none(),
                "history must not read detail JSON"
            );
            assert_eq!(row["documentId"], "book");
            assert_eq!(row["userId"], USER);
            let n = row["sequence"].as_i64().unwrap();
            assert!(before.is_none_or(|b| n < b));
            seen.push(n);
            before = Some(n);
        }
        if page["hasMore"] == false {
            break;
        }
        assert!(!rows.is_empty());
    }
    assert_eq!(
        seen,
        (2..=through + 1)
            .rev()
            .filter(|n| !matches!(n, 4 | 8))
            .collect::<Vec<_>>()
    );
    // An unreadable normal detail must not break the lightweight list.
    telemetry
        .execute(
            "UPDATE otel_timeline_events SET detail_json='{' WHERE sequence=2",
            [],
        )
        .unwrap();
    assert!(events(0, None).is_ok());
    assert!(detail(2).is_err());
    let resume = |start, after| {
        read(json!({
            "kind":"events", "traceId":"trace-a", "after":after, "through":null, "first":start
        }))
    };
    let start = first["page"]["events"][0]["sequence"].as_i64().unwrap();
    assert!(resume(0, through).is_err());
    assert!(resume(through + 1, through).is_err());
    assert_eq!(
        resume(start, through).unwrap()["page"],
        events(through, None).unwrap()["page"]
    );
    assert_eq!(
        resume(start, through + 1).unwrap()["page"]["events"],
        json!([])
    );
    telemetry
        .execute(
            "UPDATE otel_timeline_events SET detail_json='{' WHERE sequence=5",
            [],
        )
        .unwrap();
    assert!(events(0, None).is_err());
    assert!(book("book", Some(6)).is_ok());
    assert!(detail(5).is_err());
    // A retained prefix isn't parsed again. The store prunes only from the oldest end.
    assert_eq!(
        resume(start, through).unwrap()["page"]["events"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    telemetry
        .execute(
            "DELETE FROM otel_timeline_events WHERE sequence<=?1",
            [start],
        )
        .unwrap();
    assert_eq!(
        resume(start, through).unwrap(),
        json!({"traceId":"trace-a","after":through,"reset":true})
    );
    drop(telemetry);
    fs::remove_file(&log).unwrap();
    assert!(events(0, None).is_err());
    assert!(!log.exists());

    assert_eq!(
        pending("book").unwrap(),
        json!({"documentId":"book","requests":expected["pending"]["requests"]})
    );
    for doc in ["private", "shared", "", "missing"] {
        assert!(pending(doc).is_err());
    }
    assert_eq!(pending("legacy").unwrap()["requests"], json!([]));
    let db = Connection::open(&path).unwrap();
    db.execute(
        "UPDATE documents SET chapters_json='[' WHERE id='legacy'",
        [],
    )
    .unwrap();
    assert_eq!(pending("legacy").unwrap()["requests"], json!([]));
    db.execute("UPDATE document_imports SET user_id='other'", [])
        .unwrap();
    assert!(pending("book").is_err());
    db.execute("UPDATE document_imports SET user_id=?", [USER])
        .unwrap();
    db.execute(
        "UPDATE textbook_chapter_requests SET attempt_id=NULL WHERE state='pending'",
        [],
    )
    .unwrap();
    assert!(pending("book").is_err());
    db.execute("UPDATE textbook_chapter_requests SET chapter_id='bad',attempt_id='x' WHERE state='pending'",[]).unwrap();
    assert!(pending("book").is_err());
}
