use super::*;
use lexdistill_storage::desktop::{catalog::PrepareError, textbooks::LessonCommit};

const USER: &str = "student_web_01";
const NOW: i64 = 1798300800000;
fn request(changes: Value) -> Value {
    json!({"userId":USER,"documentId":"book","chapterId":"a","taskId":"job","attemptId":"try","changes":changes})
}

fn changes() -> Value {
    json!([
        {"kind":"vocabulary","action":"add","id":"v1","input":{"items":[{"word":"学校","reading":"がっこう","meaning":"校园","level":"N4","partOfSpeech":"名词","pitch":"0","explanation":"释义","usage":"搭配","contextNote":"语境","examples":[{"text":"学校へ行く。","translation":"去学校。"}]}]}},
        {"kind":"vocabulary","action":"add","id":"v2","input":{"items":[{"word":"行く","meaning":"去","level":"N5"}]}},
        {"kind":"grammar","action":"add","id":"g","input":{"items":[{"title":"へ","explanation":"方向","connection":"名词","aiExplanation":"解释"}]}},
        {"kind":"articles","action":"add","id":"p","input":{"items":[{"title":"上学","text":"朝です。","translation":"早上。"}]}},
        {"kind":"sentences","action":"add","id":"s","input":{"items":[{"text":"行きます。","speaker":"花","explanation":"敬体"}],"source":"AI"}},
        {"kind":"exercises","action":"add","id":"q","input":{"items":[{"type":"CHOICE","prompt":"哪一个？","options":["a","b"],"answer":"a","difficultyTier":1,"difficultyReason":"识字"}]}},
        {"kind":"material","action":"add","id":"m","input":{"text":"第一课"}}
    ])
}

#[test]
#[ignore = "uses real migrations, Rust catalog, FTS and failure triggers"]
fn atomic_lesson() {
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
        INSERT INTO document_imports(id,user_id,source_kind,filename,status,document_id,created_at,updated_at)
        VALUES('job','student_web_01','pdf','book.pdf','processing','book','t','t');
        INSERT INTO textbook_chapter_requests(document_id,chapter_id,task_id,input_version,state,attempt_id,attempts,updated_at)
        VALUES('book','a','job',lower(hex(randomblob(32))),'pending','try',1,'t');
        INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
        VALUES('existing','student_web_01','ja','学校','がっこう','原义','t');
        INSERT INTO textbook_articles(id,document_id,chapter_id,ord,text,source)
        VALUES('other','book','b',0,'Other line','TEXTBOOK');
        INSERT INTO textbook_fts(document_id,lesson_id,kind,ref,ja) VALUES('book','a','line','old','before');
    "#).unwrap();
    let apply = |request: Value| {
        catalog.commit_textbook_lesson(
            &path,
            USER,
            serde_json::from_value::<LessonCommit>(request).unwrap(),
            NOW,
        )
    };
    let text = |sql: &str| db.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap();
    let state = || {
        text(
            "SELECT state FROM textbook_chapter_requests WHERE document_id='book' AND chapter_id='a'",
        )
    };
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    for key in ["userId", "taskId", "attemptId", "documentId", "chapterId"] {
        let mut wrong = request(changes());
        wrong[key] = json!("other");
        assert!(apply(wrong).is_err());
    }
    let mut wrong = changes();
    wrong[5]["input"]["items"][0]["answer"] = json!("c");
    assert!(matches!(
        apply(request(wrong)),
        Err(PrepareError::Lesson("E_CONTENT_FORMAT_INVALID"))
    ));
    assert!(matches!(
        apply(request(json!([]))),
        Err(PrepareError::Lesson("E_CONTENT_MISSING"))
    ));
    let mut duplicate = changes();
    duplicate[1]["input"] = duplicate[0]["input"].clone();
    assert!(matches!(
        apply(request(duplicate)),
        Err(PrepareError::Lesson("E_CONTENT_CONFLICT"))
    ));
    db.execute_batch("CREATE TRIGGER stop_ready BEFORE UPDATE OF chapters_json ON documents BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
    assert!(apply(request(changes())).is_err());
    assert_eq!(state(), "pending");
    assert_eq!(
        count("SELECT count(*) FROM global_vocabulary WHERE word='行く'"),
        0
    );
    assert_eq!(
        text("SELECT ref FROM textbook_fts WHERE document_id='book'"),
        "old"
    );
    for table in [
        "vocabulary",
        "knowledge",
        "articles",
        "sentences",
        "exercise_items",
        "materials",
    ] {
        assert_eq!(
            count(&format!(
                "SELECT count(*) FROM textbook_{table} WHERE document_id='book' AND chapter_id='a'"
            )),
            0
        );
    }
    db.execute_batch("DROP TRIGGER stop_ready;").unwrap();
    let receipt = apply(request(changes())).unwrap();
    assert_eq!(
        receipt,
        json!({"documentId":"book","lessonId":"a","allLessonsReady":true,
        "stats":{"vocabCount":2,"grammarCount":1,"exerciseCount":1,"hasPassage":true}})
    );
    assert_eq!(state(), "committed");
    assert!(apply(request(changes())).is_err());
    assert_eq!(
        text("SELECT meaning FROM global_vocabulary WHERE id='existing'"),
        "原义"
    );
    assert_eq!(
        text("SELECT meaning FROM textbook_vocabulary WHERE vocabulary_id='existing'"),
        "校园"
    );
    assert_eq!(
        text("SELECT jlpt_level||level_source FROM global_vocabulary WHERE word='行く'"),
        "N5MODEL_ESTIMATE"
    );
    assert_eq!(
        count("SELECT count(*) FROM textbook_fts WHERE document_id='book'"),
        5
    );
    assert_eq!(
        text(
            "SELECT lesson_id FROM textbook_fts WHERE textbook_fts MATCH 'Other' AND document_id='book'"
        ),
        "b"
    );
    db.execute_batch("UPDATE textbook_chapter_requests SET state='pending',attempt_id='next',attempts=2 WHERE chapter_id='a'").unwrap();
    let edit = |changes: Value| {
        let mut req = request(changes);
        req["attemptId"] = json!("next");
        apply(req)
    };
    let mut patch = json!([
        {"kind":"articles","action":"update","id":"p","input":{"items":[{"text":"Updated text"}]}},
        {"kind":"sentences","action":"delete","id":"s"},
        {"kind":"material","action":"delete","id":"m"},
        {"kind":"articles","action":"delete","id":"other"}
    ]);
    assert!(matches!(
        edit(patch.clone()),
        Err(PrepareError::Lesson("E_CONTENT_REF_STALE"))
    ));
    assert_eq!(state(), "pending");
    assert_eq!(
        text("SELECT text FROM textbook_articles WHERE id='p'"),
        "朝です。"
    );
    patch.as_array_mut().unwrap().pop();
    edit(patch).unwrap();
    assert_eq!(
        count("SELECT count(*) FROM textbook_fts WHERE document_id='book'"),
        4
    );
    assert_eq!(
        text("SELECT ref FROM textbook_fts WHERE textbook_fts MATCH 'Updated'"),
        "p"
    );
    assert_eq!(
        count("SELECT count(*) FROM textbook_materials WHERE document_id='book'"),
        0
    );
}
