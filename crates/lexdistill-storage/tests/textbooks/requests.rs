use super::*;
use lexdistill_storage::desktop::textbooks::ChapterRequest;

const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;

#[test]
#[ignore = "real Gateway checkpoint, concurrent claims and forced failure on the second write"]
fn chapter_transitions() {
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
    assert!(
        Command::new("bun")
            .arg("tests/textbooks_reference.ts")
            .arg(&path)
            .arg(dir.path().join("expected.json"))
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(&file).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let command = |attempt: &str, change: Value| {
        json!({
            "userId":USER, "documentId":"book", "taskId":"task", "chapterId":"first",
            "attemptId":attempt, "change": change
        })
    };
    let apply = |q| {
        catalog.change_chapter_request(
            &path,
            USER,
            serde_json::from_value::<ChapterRequest>(q).unwrap(),
            NOW,
        )
    };
    let state = || {
        db.query_row(
            "SELECT state,attempt_id,attempts,status FROM textbook_chapter_requests r
        JOIN document_imports i ON i.id=r.task_id WHERE chapter_id='first'",
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .unwrap()
    };
    let settle = |a| command(a, json!({"state":"settled"}));
    let claim = |a, n| command(a, json!({"state":"pending","maxAttempts":n}));
    let abandon = |a| command(a, json!({"state":"abandoned","acceptDuplicateCost":true}));
    // Two deliveries of a prepared chapter must only grant permission to send once.
    db.execute(
        "UPDATE textbook_chapter_requests SET state='prepared',attempt_id=NULL,attempts=0
         WHERE document_id='book' AND chapter_id='first'",
        [],
    )
    .unwrap();
    let barrier = std::sync::Barrier::new(2);
    let dispatch = || {
        barrier.wait();
        apply(claim("attempt-first", 2)).is_ok()
    };
    std::thread::scope(|scope| {
        let other = scope.spawn(dispatch);
        assert_ne!(dispatch(), other.join().unwrap());
    });
    let previous = state();
    assert_eq!(
        previous,
        (
            "pending".into(),
            "attempt-first".into(),
            1,
            "processing".into()
        )
    );
    for (field, value) in [
        ("userId", "other"),
        ("documentId", "private"),
        ("chapterId", "second"),
        ("chapterId", "missing"),
        ("taskId", "missing"),
        ("attemptId", "late"),
    ] {
        let mut cmd = abandon("attempt-first");
        cmd[field] = json!(value);
        assert!(apply(cmd).is_err());
    }
    let mut denied = abandon("attempt-first");
    denied["change"]["acceptDuplicateCost"] = json!(false);
    assert!(apply(denied).is_err());
    assert!(apply(claim("overlap", 2)).is_err());
    assert_eq!(state(), previous);
    assert_eq!(apply(settle("attempt-first")).unwrap(), "settled");
    assert!(apply(settle("attempt-first")).is_err());
    assert!(apply(claim("attempt-first", 2)).is_err());
    assert!(apply(claim("retry", 1)).is_err());
    assert!(apply(claim("retry", 7)).is_err());
    assert!(apply(claim(" ", 2)).is_err());
    db.execute(
        "UPDATE document_imports SET user_id='other' WHERE id='task'",
        [],
    )
    .unwrap();
    assert!(apply(claim("retry", 2)).is_err());
    db.execute(
        "UPDATE document_imports SET user_id=?1 WHERE id='task'",
        [USER],
    )
    .unwrap();
    assert_eq!(apply(claim("retry", 2)).unwrap(), "pending");
    assert!(apply(settle("attempt-first")).is_err());
    assert!(apply(abandon("attempt-first")).is_err());
    assert_eq!(
        state(),
        ("pending".into(), "retry".into(), 2, "processing".into())
    );
    db.execute_batch("CREATE TRIGGER deny_update BEFORE UPDATE ON document_imports BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
    assert!(apply(abandon("retry")).is_err());
    assert_eq!(
        state(),
        ("pending".into(), "retry".into(), 2, "processing".into())
    );
    db.execute_batch(
        "DROP TRIGGER deny_update;UPDATE document_imports SET status='failed' WHERE id='task';",
    )
    .unwrap();
    assert_eq!(apply(abandon("retry")).unwrap(), "abandoned");
    assert!(apply(abandon("retry")).is_err());
    assert!(apply(claim("late", 3)).is_err());
    assert_eq!(
        state(),
        ("abandoned".into(), "retry".into(), 2, "failed".into())
    );
    assert!(db.query_row("SELECT error='已放弃未决结果，外部执行和计费状态未知。' AND i.updated_at=r.updated_at
        FROM document_imports i JOIN textbook_chapter_requests r ON i.id=r.task_id WHERE chapter_id='first'",[], |r|r.get::<_,bool>(0)).unwrap());
    let pending = catalog
        .textbook_read(
            &path,
            USER,
            Request::Pending {
                document_id: "book".into(),
            },
            NOW,
        )
        .unwrap();
    assert_eq!(pending["requests"], json!([]));
    assert_eq!(
        db.query_row(
            "SELECT state FROM textbook_chapter_requests WHERE chapter_id='second'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "committed"
    );
}
