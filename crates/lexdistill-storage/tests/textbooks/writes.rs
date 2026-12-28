use super::*;
use lexdistill_storage::desktop::{Error, catalog::PrepareError, textbooks::Write};

pub(super) fn writes(catalog: &Catalog, path: &std::path::Path, db: &Connection) {
    let user = "student_web_01";
    let save = |input: Value| {
        catalog.textbook_write(
            path,
            user,
            serde_json::from_value::<Write>(input).unwrap(),
            1800000000000,
        )
    };
    let position = || {
        catalog
            .textbook_read(
                path,
                user,
                Request::Position {
                    document_id: "book".into(),
                },
                0,
            )
            .unwrap()
    };
    let old = position();
    let request = |id: &str, lesson: &str, baseline: &Value| {
        json!({"kind":"savePosition","documentId":id,
      "locator":{"lessonId":lesson},"expected":baseline["revision"]})
    };
    assert_eq!(save(request("book", "second", &old)).unwrap(), old);
    for id in ["private", "missing"] {
        assert!(save(request(id, "first", &Value::Null)).is_err());
    }
    assert!(save(request("book", "imaginary", &old)).is_err());
    assert_eq!(old, position());
    let first = save(request("book", "first", &old)).unwrap();
    assert_eq!(first["locator"], json!({"lessonId":"first"}));
    assert_eq!(position(), first);
    let mut page = request("book", "second", &first);
    page["locator"] = json!({"lessonId":"second","page":3,"viewMode":"PDF_PAGE"});
    let second = save(page.clone()).unwrap();
    assert_ne!(first["revision"], second["revision"]);
    assert_eq!(save(page).unwrap(), second);
    assert!(matches!(
        save(request("book", "first", &first)),
        Err(PrepareError::Storage(Error::Stale))
    ));
    assert_eq!(position(), second);
    let mut bad = request("book", "second", &second);
    bad["locator"]["page"] = json!(0);
    assert!(save(bad).is_err());
    assert_eq!(position(), second);
    assert!(save(request("legacy", "child", &Value::Null)).is_ok());
    assert!(save(request("shared", "first", &Value::Null)).is_ok());
    let race = |page| {
        let mut cmd = request("book", "second", &second);
        cmd["locator"]["page"] = json!(page);
        save(cmd)
    };
    std::thread::scope(|scope| {
        let a = scope.spawn(|| race(5));
        let b = scope.spawn(|| race(6));
        let results = [a.join().unwrap(), b.join().unwrap()];
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(
            results
                .iter()
                .any(|r| matches!(r, Err(PrepareError::Storage(Error::Stale))))
        );
        assert_eq!(
            results.into_iter().find_map(Result::ok).unwrap(),
            position()
        );
    });
    let foreign: String = db
        .query_row(
            "SELECT locator FROM reading_positions WHERE user_id='other' AND document_id='book'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&foreign).unwrap(),
        json!({"lessonId":"first"})
    );

    let annotation = |doc: &str| {
        json!({"kind":"annotate","requestId":"stable-request","documentId":doc,
        "input":{"kind":"VOCAB","quote":"  river  ","note":"my note","startOffset":3,"endOffset":12,"pageNumber":2}})
    };
    for id in ["private", "missing"] {
        assert!(save(annotation(id)).is_err());
    }
    let mut invalid = annotation("book");
    invalid["input"]["endOffset"] = json!(1);
    assert!(save(invalid.clone()).is_err());
    invalid["input"]["createdBy"] = json!("AGENT");
    assert!(serde_json::from_value::<Write>(invalid).is_err());
    let count = |table: &str| {
        db.query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE id LIKE '%stable-request'"),
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    db.execute_batch("CREATE TRIGGER fail_capture BEFORE INSERT ON selection_contexts BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(save(annotation("shared")).is_err());
    assert_eq!(count("annotations"), 0);
    db.execute_batch("DROP TRIGGER fail_capture").unwrap();
    let saved = save(annotation("shared")).unwrap();
    assert_eq!(saved["userId"], user);
    assert_eq!(saved["createdBy"], "USER");
    assert_eq!(saved["pageNumber"], 2);
    assert_eq!(saved, save(annotation("shared")).unwrap());
    let mut changed = annotation("shared");
    changed["input"]["note"] = json!("different");
    assert!(save(changed).is_err());
    assert!(save(annotation("book")).is_err());
    assert_eq!(count("annotations"), 1);
    assert_eq!(count("selection_contexts"), 1);
    let context:String=db.query_row("SELECT json_array(user_id,document_id,language,surface,normalized_text,start_offset,end_offset)
        FROM selection_contexts WHERE id='sel_stable-request'",[],|r|r.get(0)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&context).unwrap(),
        json!([user, "shared", "en", "river", "river", 3, 12])
    );
    let mut long = annotation("legacy");
    long["requestId"] = json!("long-text");
    long["input"]["quote"] = json!("語".repeat(499) + "😀" + &"字".repeat(1800));
    assert!(save(long).is_ok());
    let lengths:(i64,i64)=db.query_row("SELECT length(surface),length(normalized_text) FROM selection_contexts WHERE id='sel_long-text'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(lengths, (499, 1999));
    let fresh = path.with_file_name("seeded.db");
    catalog.ensure_store(&fresh, user, 1800000000000).unwrap();
    let readings = catalog
        .reading_sets(&fresh, user, None, None, 1800000000000)
        .unwrap();
    let seed = readings[0]["id"].as_str().unwrap();
    let note = serde_json::from_value(annotation(seed)).unwrap();
    assert!(
        catalog
            .textbook_write(&fresh, user, note, 1800000000000)
            .is_ok()
    );
}
