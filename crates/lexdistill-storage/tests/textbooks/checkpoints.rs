use super::*;
use lexdistill_storage::desktop::textbooks::Checkpoint;

const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;
fn input() -> Value {
    json!({"operation":"openTextbookImport","userId":USER,"documentId":"book","title":" Reading ",
        "filename":"Reading.pdf","language":"en","sourceFingerprint":"b".repeat(64),
        "entries":[{"id":"u","level":"unit","title":"Unit","startPage":1},
            {"id":"a","parentId":"u","title":" First ","level":"lesson","startPage":2},
            {"id":"b","parentId":"u","title":"Next","level":"lesson","startPage":5,"endPage":9}],
        "chapterIds":["a","b"],"inputVersion":"a".repeat(64)})
}

#[test]
#[ignore = "uses a real desktop catalog, current migrations and SQLite transactions"]
fn create_resume_and_finish() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    catalog.ensure_store(&path, USER, NOW).unwrap();
    let db = Connection::open(&path).unwrap();
    let apply = |value: Value, id: &str| {
        catalog.textbook_checkpoint(
            &path,
            USER,
            serde_json::from_value::<Checkpoint>(value).unwrap(),
            id,
            NOW,
        )
    };
    let counts = || {
        db.query_row(
            "SELECT (SELECT count(*) FROM documents WHERE id='book'),
        (SELECT count(*) FROM document_imports WHERE document_id='book'),
        (SELECT count(*) FROM textbook_chapter_requests WHERE document_id='book')",
            [],
            |r| Ok([r.get::<_, u32>(0)?, r.get(1)?, r.get(2)?]),
        )
        .unwrap()
    };
    let finish = |id: &str| {
        json!({"operation":"finishTextbookImport","userId":USER,"documentId":"book",
        "taskId":id,"inputVersion":"a".repeat(64),"status":"done","lessons":2})
    };
    let mut bad = input();
    bad["chapterIds"] = json!(["a", "a"]);
    assert!(apply(bad, "wrong").is_err());
    db.execute_batch(
        "CREATE TRIGGER block_second BEFORE INSERT ON textbook_chapter_requests
        WHEN new.chapter_id='b' BEGIN SELECT RAISE(ABORT,'error'); END;",
    )
    .unwrap();
    assert!(apply(input(), "first").is_err());
    assert_eq!(counts(), [0, 0, 0]);
    db.execute_batch("DROP TRIGGER block_second;").unwrap();
    let first = apply(input(), "first").unwrap();
    assert_eq!(counts(), [1, 1, 2]);
    assert_eq!(first["task"]["id"], "first");
    assert_eq!(
        first["outline"],
        json!({"documentId":"book","title":"Reading",
        "minPage":2,"maxPage":9,"lessonCount":2,"totalEntries":2})
    );
    assert_eq!(first["committed"], json!([]));
    assert!(apply(finish("first"), "unused").is_err());
    for (key, v) in [
        ("userId", json!("someone")),
        ("sourceFingerprint", json!("c".repeat(64))),
        ("language", json!("ko")),
    ] {
        let mut wrong = input();
        wrong[key] = v;
        assert!(apply(wrong, "wrong").is_err());
    }
    db.execute_batch("UPDATE textbook_chapter_requests SET state='pending',attempt_id='try',attempts=1 WHERE chapter_id='a';").unwrap();
    let mut changed = input();
    changed["inputVersion"] = json!("c".repeat(64));
    assert!(apply(changed.clone(), "new").is_err());
    assert!(apply(input(), "same").is_err());
    db.execute_batch(
        "UPDATE textbook_chapter_requests SET state='committed' WHERE chapter_id='a';",
    )
    .unwrap();
    assert!(apply(input(), "inconsistent").is_err());
    // Changing model settings must not hide a missing committed chapter.
    assert!(apply(changed.clone(), "inconsistent-next").is_err());
    assert_eq!(counts(), [1, 1, 2]);
    db.execute_batch("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].status','ready') WHERE id='book';
      UPDATE textbook_chapter_requests SET state='settled',attempt_id='retry',attempts=2 WHERE chapter_id='b';").unwrap();
    let resumed = apply(input(), "second").unwrap();
    assert_eq!(resumed["task"], first["task"]);
    assert_eq!(resumed["committed"], json!(["a"]));
    assert_eq!(
        db.query_row(
            "SELECT attempts FROM textbook_chapter_requests WHERE chapter_id='b'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    let next = apply(changed, "new").unwrap();
    assert_eq!(next["task"]["id"], "new");
    assert_eq!(counts(), [1, 2, 2]);
    assert_eq!(
        db.query_row(
            "SELECT status FROM document_imports WHERE id='first'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "failed"
    );
    assert!(apply(finish("first"), "unused").is_err());
    assert!(apply(finish("new"), "unused").is_err());
    let mut done = finish("new");
    done["inputVersion"] = json!("c".repeat(64));
    db.execute_batch("UPDATE documents SET chapters_json=json_set(chapters_json,'$[1].status','ready') WHERE id='book';
      UPDATE textbook_chapter_requests SET state='committed',attempt_id='done',attempts=1 WHERE chapter_id='b';
      CREATE TRIGGER fail_finish BEFORE UPDATE ON document_imports BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
    assert!(apply(done.clone(), "unused").is_err());
    db.execute_batch("DROP TRIGGER fail_finish;").unwrap();
    let mut wrong = done.clone();
    wrong["lessons"] = json!(1);
    assert!(apply(wrong, "unused").is_err());
    let result = apply(done.clone(), "unused").unwrap();
    assert_eq!(result["task"]["status"], "done");
    assert_eq!(result["task"]["lessons"], 2);
    assert_eq!(apply(done.clone(), "unused").unwrap(), result);
    done["status"] = json!("failed");
    done["error"] = json!("late");
    assert!(apply(done, "unused").is_err());

    // Failed work can still have unresolved charges. Closing it is idempotent,
    // but neither the same nor a new input may replace that pending request.
    let mut next = input();
    next["filename"] = json!(format!("{}😀", "a".repeat(255)));
    let third = apply(next, "third").unwrap();
    assert_eq!(third["task"]["filename"], "a".repeat(255));
    db.execute_batch("UPDATE textbook_chapter_requests SET state='pending',attempt_id='unresolved',attempts=1 WHERE chapter_id='a';").unwrap();
    assert!(apply(finish("third"), "unused").is_err());
    let mut failed = finish("third");
    failed["status"] = json!("failed");
    failed["lessons"] = json!(0);
    failed["error"] = json!("已取消");
    let saved = apply(failed.clone(), "unused").unwrap();
    assert_eq!(saved["task"]["error"], "已取消");
    assert_eq!(saved, apply(failed, "unused").unwrap());
    assert!(apply(input(), "unused").is_err());
    let mut different = input();
    different["inputVersion"] = json!("d".repeat(64));
    assert!(apply(different, "unused").is_err());
    assert_eq!(counts(), [1, 3, 2]);
    let mut injected = input();
    injected["path"] = json!("other.db");
    assert!(serde_json::from_value::<Checkpoint>(injected).is_err());
}
