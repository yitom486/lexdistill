mod common;
use common::{NOW, OWNER};
use lexdistill_storage::desktop::{
    catalog::PrepareError,
    textbooks::{Request, TextImport},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, sync::Barrier};

fn selected(path: &std::path::Path) -> Result<TextImport, PrepareError> {
    TextImport::from_file(path, "3577b521-32ba-444b-9dfc-f2620964be86".to_owned())
}

#[test]
fn only_bounded_utf8_text_files_are_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("chapter.MD");
    let invalid = |p: &std::path::Path, reason: &str| {
        let message = selected(p).err().expect("expected rejection").to_string();
        assert!(message.contains(reason), "{message}");
        assert!(!message.contains(dir.path().to_str().unwrap()));
    };
    invalid(std::path::Path::new("lesson.txt"), "本机");
    invalid(&file, "读取");
    fs::write(&file, b"\xef\xbb\xbfhello").unwrap();
    assert!(selected(&file).is_ok());
    for data in [&b"\xff\xfeH\x00"[..], &b"abc\x80def"[..]] {
        fs::write(&file, data).unwrap();
        invalid(&file, "UTF-8");
    }
    fs::write(&file, "a\0b").unwrap();
    invalid(&file, "空字符");
    fs::write(&file, " \n\u{feff}\n").unwrap();
    invalid(&file, "空");
    fs::File::create(&file)
        .unwrap()
        .set_len(5 * 1024 * 1024 + 1)
        .unwrap();
    invalid(&file, "5 MB");
    let other = dir.path().join("bad.txt.pdf");
    fs::write(&other, "valid text").unwrap();
    invalid(&other, "TXT");
    // Trimming the name for storage must not leave only an extension.
    let blank_name = dir.path().join("  .md");
    fs::write(&blank_name, "valid text").unwrap();
    invalid(&blank_name, "TXT");
    let folder = dir.path().join("folder.txt");
    fs::create_dir(&folder).unwrap();
    invalid(&folder, "普通文件");
    #[cfg(unix)]
    {
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&other, &link).unwrap();
        invalid(&link, "普通文件");
    }
}

#[test]
fn file_and_paste_share_one_completed_import() {
    let dir = tempfile::tempdir().unwrap();
    let catalog = common::store(&dir.path().join("initial.db"));
    let path = dir.path().join("initial.db");
    let db = Connection::open(&path).unwrap();
    let file = dir.path().join("会話.MarKDown");
    let text = "# 第一課\nA: こんにちは（你好）\n# 第二課\nB: また明日（明天见）";
    fs::write(&file, format!("\u{feff}{text}")).unwrap();
    let save = || catalog.import_text(&path, OWNER, selected(&file).unwrap(), NOW);
    db.execute_batch("CREATE TRIGGER fail_file BEFORE INSERT ON document_imports BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(save().is_err());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM documents WHERE title='会話'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER fail_file").unwrap();
    let receipt = save().unwrap();
    assert_eq!(receipt["title"], "会話");
    assert_eq!(receipt["language"], "ja");
    assert_eq!(receipt["lessons"], 2);
    assert_eq!(receipt["filename"], "会話.MarKDown");
    assert!(!receipt.to_string().contains(dir.path().to_str().unwrap()));
    let paste=serde_json::from_value(json!({"requestId":"ec0efda7-3728-4b29-9f09-59a1a36353a5","filename":"会話.MarKDown","text":text})).unwrap();
    let retry = catalog.import_text(&path, OWNER, paste, NOW + 1).unwrap();
    assert_eq!(retry["taskId"], receipt["taskId"]);
    assert_eq!(retry["documentId"], receipt["documentId"]);
    fs::write(&file, "# Unit 1\nA different book.").unwrap();
    assert!(save().is_err());
    let input =
        TextImport::from_file(&file, "fcfbc82a-5b00-4ea1-a94f-608c889bcc8d".into()).unwrap();
    let other = catalog.import_text(&path, OWNER, input, NOW + 2).unwrap();
    assert_ne!(receipt["documentId"], other["documentId"]);
    assert_eq!(db.query_row("SELECT count(*) FROM document_imports WHERE filename='会話.MarKDown' AND status='done'",[],|r|r.get::<_,i64>(0)).unwrap(),2);
}

#[test]
fn text_import_retry() {
    let dir = tempfile::tempdir().unwrap();
    let catalog = common::store(&dir.path().join("initial.db"));
    let path = dir.path().join("initial.db");
    let db = Connection::open(&path).unwrap();
    let input = &json!({"requestId":"3577b521-32ba-444b-9dfc-f2620964be86","filename":"Lesson.md","text":"We walk to school."});
    let save = |v: &Value| {
        catalog.import_text(
            &path,
            OWNER,
            serde_json::from_value(v.clone()).unwrap(),
            NOW,
        )
    };
    let counts = || {
        ["documents", "document_imports", "content_segments"].map(|t| {
            db.query_row(&format!("select count(*) from {t}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
        })
    };
    let initial = counts();
    for text in [
        " \n".into(),
        "# 目次\n1234".into(),
        "one\0two".into(),
        "あ".repeat(1800000),
        "a".repeat(2000001),
        "one\n".repeat(301),
        (1..=65)
            .map(|i| format!("# 第{i}課\nこんにちは\n"))
            .collect(),
    ] {
        let mut bad = input.clone();
        bad["text"] = json!(text);
        assert!(save(&bad).is_err());
    }
    assert_eq!(counts(), initial);
    for table in ["documents", "document_imports", "content_segments"] {
        db.execute_batch(&format!(
            "CREATE TRIGGER fail BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT,'test'); END;"
        ))
        .unwrap();
        assert!(save(input).is_err());
        db.execute_batch("DROP TRIGGER fail").unwrap();
        assert_eq!(counts(), initial);
    }
    let barrier = Barrier::new(2);
    let race = || {
        barrier.wait();
        save(input).unwrap()
    };
    let result = std::thread::scope(|s| {
        let handle = s.spawn(race);
        let r = race();
        assert_eq!(handle.join().unwrap(), r);
        r
    });
    let id = result["documentId"].as_str().unwrap();
    let mut changed = input.clone();
    changed["text"] = json!("Changed content.");
    assert!(save(&changed).is_err());
    let mut retry = input.clone();
    retry["requestId"] = json!("602cb56c-f56f-4e97-b354-f4fe065ed904");
    assert_eq!(save(&retry).unwrap()["documentId"], id);
    assert_eq!(counts(), initial.map(|n| n + 1));
    assert!(
        catalog
            .textbook_read(&path, "other", Request::Books, NOW)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["id"] != id)
    );
    db.execute("DELETE FROM content_segments WHERE document_id=?", [id])
        .unwrap();
    assert!(save(input).is_err());
    assert_eq!(counts()[1], initial[1] + 1);
}
