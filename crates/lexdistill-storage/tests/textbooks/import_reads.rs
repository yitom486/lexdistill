use super::*;
use lexdistill_storage::desktop::textbooks::ImportQuery;
const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;

#[test]
#[ignore = "uses the production catalog and SQLite schema"]
fn scoped_import_reads() {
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
    db.execute_batch(r#"
        INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
        VALUES('book','student_web_01','Lessons','ja','user_import','',
        '[{"id":"a","order":1,"status":"pending","title":"A","startPage":1,"endPage":2},{"id":"b","order":2,"status":"ready","title":"B","startPage":3,"endPage":4}]','t','t');
        INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
        VALUES('existing','student_web_01','ja','学校','がっこう','原义','t');
        INSERT INTO textbook_articles(id,document_id,chapter_id,ord,text,source)
        VALUES('other','book','b',0,'Other line','TEXTBOOK');
        INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning)
        VALUES('v','book','b',0,'existing','学校');
    "#).unwrap();

    let stats = json!({"operation":"assetStats","userId":USER,"documentId":"book"});
    let chapter =
        json!({"operation":"readChapter","userId":USER,"documentId":"book","chapterId":"b"});
    let slots = json!({"operation":"lessonSlots","userId":USER,"documentId":"book"});
    let read = |input: &Value| {
        catalog.textbook_import_read(
            &path,
            USER,
            serde_json::from_value::<ImportQuery>(input.clone()).unwrap(),
            NOW,
        )
    };
    db.execute_batch(
        "INSERT INTO textbook_articles(id,document_id,chapter_id,ord,text,source)
        VALUES ('orphan','book','gone',0,'orphan','TEXTBOOK');",
    )
    .unwrap();
    let report = read(&stats).unwrap();
    assert_eq!(report["userId"], USER);
    assert_eq!(report["data"]["lessons"], 2);
    assert_eq!(report["data"]["readyLessons"], 1);
    assert_eq!(report["data"]["passageLessons"], 1);
    assert_eq!(report["data"]["lines"], 1);
    assert_eq!(report["data"]["lessonDetails"][0]["lineCount"], 0);
    assert_eq!(
        read(&slots).unwrap()["data"]["slots"][1]["hasPassage"],
        true
    );
    let book = &read(&chapter).unwrap()["data"]["document"];
    assert_eq!(book["chapters"].as_array().unwrap().len(), 1);
    assert_eq!(book["articles"].as_array().unwrap().len(), 1);
    assert_eq!(book["articles"][0]["text"], "Other line");
    let owner = json!({"operation":"requireDocument","userId":USER,"documentId":"book"});
    let preview =
        json!({"operation":"previewChapter","userId":USER,"documentId":"book","chapterId":"b"});
    let hash = "a".repeat(64);
    let find = json!({"operation":"findPdf","userId":USER,"fingerprint":hash});
    let inspect = json!({"operation":"inspectPdf","userId":USER,"fingerprint":hash});
    assert_eq!(read(&owner).unwrap()["data"], json!({"documentId":"book"}));
    assert_eq!(read(&preview).unwrap(), read(&chapter).unwrap());
    assert_eq!(
        read(&find).unwrap()["data"],
        json!({"fingerprint":hash,"documentId":null})
    );
    let mut invalid = find.clone();
    invalid["fingerprint"] = json!("bad");
    assert!(read(&invalid).is_err());
    db.execute("UPDATE documents SET source_fingerprint=?1", [&hash])
        .unwrap();
    assert_eq!(read(&find).unwrap()["data"]["documentId"], "book");
    assert_eq!(
        read(&inspect).unwrap()["data"]["report"]["matchedDocument"]["lineCount"],
        1
    );
    for query in [&chapter, &stats, &slots, &owner, &preview, &find, &inspect] {
        let mut wrong = query.clone();
        wrong["userId"] = json!("else");
        assert!(read(&wrong).is_err());
        wrong["extra"] = json!(true);
        assert!(serde_json::from_value::<ImportQuery>(wrong).is_err());
    }
    db.execute_batch("UPDATE global_vocabulary SET language='en'")
        .unwrap();
    assert!(read(&chapter).is_err());
    assert!(
        read(&preview).is_err(),
        "invalid dictionary link must not look like an empty chapter"
    );
    db.execute_batch("UPDATE global_vocabulary SET language='ja'")
        .unwrap();
    let mut unknown = chapter.clone();
    unknown["chapterId"] = json!("gone");
    assert!(read(&unknown).is_err());
    db.execute_batch("UPDATE documents SET user_id='other'")
        .unwrap();
    assert!(read(&chapter).is_err());
    assert!(read(&stats).is_err());
    assert!(read(&owner).is_err());
    assert!(read(&preview).is_err());
    assert_eq!(read(&find).unwrap()["data"]["documentId"], Value::Null);
    assert_eq!(read(&slots).unwrap()["data"]["slots"], json!([]));
    db.execute_batch("UPDATE documents SET source_kind='curriculum_textbook'")
        .unwrap();
    assert_eq!(read(&stats).unwrap()["data"]["lines"], 1);
    assert_eq!(read(&find).unwrap()["data"]["documentId"], "book");
    assert!(read(&owner).is_err());
    assert!(read(&preview).is_err());
    assert!(read(&chapter).is_err());
    db.execute_batch("UPDATE documents SET user_id='student_web_01',chapters_json=json_set(chapters_json,'$[0].id','b')").unwrap();
    assert!(read(&chapter).is_err());
    assert!(read(&stats).is_err());
}
