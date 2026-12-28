use lexdistill_storage::desktop::{
    catalog::{Catalog, PrepareError},
    textbooks::{Request, TextImport},
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, process::Command, sync::Barrier};

const OWNER: &str = "student_web_01";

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
#[ignore = "compares native file import and paste with the real catalog and rollback"]
fn file_and_paste_share_one_completed_import() {
    let (dir, catalog, _) = fixture();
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

const NOW: i64 = 1798300800000;
fn fixture() -> (tempfile::TempDir, Catalog, Vec<Value>) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("catalog.json");
    for (script, dest) in [
        (
            "../../apps/desktop/scripts/review-catalog.ts",
            file.as_path(),
        ),
        ("tests/text_import.ts", dir.path()),
    ] {
        assert!(
            Command::new("bun")
                .arg(script)
                .arg(dest)
                .status()
                .unwrap()
                .success()
        );
    }
    let cases = serde_json::from_slice(&fs::read(dir.path().join("cases.json")).unwrap()).unwrap();
    (
        dir,
        Catalog::decode(&fs::read(file).unwrap()).unwrap(),
        cases,
    )
}

#[test]
#[ignore = "compares pasted lessons, offsets, metadata and task records to Gateway imports"]
fn text_import_parity() {
    let (dir, catalog, cases) = fixture();
    let path = dir.path().join("initial.db");
    let db = Connection::open(&path).unwrap();
    for case in cases {
        let input = serde_json::from_value(case["input"].clone()).unwrap();
        let r = catalog.import_text(&path, OWNER, input, NOW).unwrap();
        let id = r["documentId"].as_str().unwrap();
        let summary = &case["summary"];
        assert_eq!(r["requestId"], case["input"]["requestId"]);
        assert_eq!(r["lessons"], case["lessons"]);
        assert_eq!(r["title"], summary["title"]);
        assert_eq!(r["language"], summary["language"]);
        let raw=db.query_row("SELECT ast_json FROM documents WHERE id=? AND user_id=? AND source_kind='user_import' AND title=? AND language=? AND content=? AND source_publisher=?",params![id,OWNER,summary["title"].as_str(),summary["language"].as_str(),summary["content"].as_str(),summary["source_publisher"].as_str()],|row|row.get::<_,String>(0)).unwrap();
        let ast: Value = serde_json::from_str(&raw).unwrap();
        let mut expected = case["ast"].clone();
        expected["id"] = ast["id"].clone();
        expected["publisher"] = summary["source_publisher"].clone();
        for (i, lesson) in expected["lessons"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            lesson["id"] = json!(format!("{}-l{}", ast["id"].as_str().unwrap(), i + 1));
        }
        assert_eq!(ast, expected);
        let chapter = catalog
            .textbook_read(
                &path,
                OWNER,
                Request::Chapter {
                    document_id: id.into(),
                    node_id: ast["lessons"][0]["id"].as_str().unwrap().into(),
                },
                NOW,
            )
            .unwrap();
        assert_eq!(chapter["document"]["ast"], expected);
        let task=db.query_row("SELECT source_kind,filename,status,lessons FROM document_imports WHERE document_id=? AND user_id=? AND id=? AND error IS NULL",params![id,OWNER,r["taskId"].as_str()],|row|Ok(json!({"source_kind":row.get::<_,String>(0)?,"filename":row.get::<_,String>(1)?,"status":row.get::<_,String>(2)?,"lessons":row.get::<_,i64>(3)?}))).unwrap();
        assert_eq!(task, case["task"]);
        let mut st=db.prepare("SELECT ord,kind,text,start_offset,end_offset,hash FROM content_segments WHERE document_id=? AND lesson_id='' ORDER BY ord").unwrap();
        let segments:Vec<Value>=st.query_map([id],|row|{
    let i=row.get::<_,i64>(0)?;
    let text=row.get::<_,String>(2)?;
    assert_eq!(row.get::<_,String>(5)?,format!("{:x}",Sha256::digest(format!("v1|{id}||{i}|{text}"))));
    Ok(json!({"ord":i,"kind":row.get::<_,String>(1)?,"text":text,"start_offset":row.get::<_,i64>(3)?,"end_offset":row.get::<_,i64>(4)?}))
  }).unwrap().map(Result::unwrap).collect();
        assert_eq!(json!(segments), case["segments"]);
        let books = catalog
            .textbook_read(&path, OWNER, Request::Books, NOW)
            .unwrap();
        let book = books
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == id)
            .unwrap();
        assert_eq!(book["textImport"]["taskId"], r["taskId"]);
        assert_eq!(book["textImport"]["lessons"], case["lessons"]);
        assert_eq!(book["textImport"]["filename"], case["input"]["filename"]);
    }
}

#[test]
#[ignore = "checks atomicity, retries and boundaries with real import tables"]
fn text_import_retry() {
    let (dir, catalog, cases) = fixture();
    let path = dir.path().join("initial.db");
    let db = Connection::open(&path).unwrap();
    let input = &cases[0]["input"];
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
