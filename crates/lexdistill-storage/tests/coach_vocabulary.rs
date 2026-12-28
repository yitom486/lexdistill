use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;

#[test]
#[ignore = "checks vocabulary teaching against an isolated Gateway store"]
fn coach_vocabulary() {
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
    let request = |q: Value| json!({"operation":"studyDictionary","userId":USER,"query":q});
    let study =
        |input| catalog.study_request(&path, USER, serde_json::from_value(input).unwrap(), NOW);
    let call = |q: Value| study(request(q));
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    db.execute("INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,jlpt_level,created_at) VALUES('school',?1,'ja','学校','がっこう','学校','N5','now')",[USER]).unwrap();
    let read = json!({"action":"word","language":"ja","vocabularyId":"school"});
    let row = call(read.clone()).unwrap();
    assert_eq!(row["data"]["entries"][0]["word"], "学校");
    let mut foreign = request(read);
    foreign["userId"] = json!("other");
    assert!(study(foreign).is_err());
    assert_eq!(
        count("SELECT learning_version FROM global_vocabulary WHERE id='school'"),
        0
    );
    db.execute("INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
     VALUES('book',?1,'测试教材','ja','user_import','','[{\"id\":\"a\",\"title\":\"第一课\",\"level\":\"lesson\",\"startPage\":1}]','now','now')",[USER]).unwrap();
    db.execute_batch(
        "INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning)
     VALUES('row','book','a',0,'school','本课学校');",
    )
    .unwrap();
    let resolve = json!({"action":"resolveWord","textbookVocabularyId":"row"});
    assert_eq!(
        call(resolve.clone()).unwrap()["data"]["word"],
        json!({"vocabularyId":"school","language":"ja"})
    );
    let mastery = json!({"action":"mastery","language":"ja"});
    assert_eq!(
        call(mastery).unwrap()["data"]["rows"],
        json!([{"jlpt":"N5","total":1,"stable":0}])
    );
    let query = json!({"action":"word","language":"ja","vocabularyId":"school"});
    let global = json!({"action":"saveLearning","input":{"taskId":"vl-1","sessionId":"teach","language":"ja",
       "target":{"kind":"global","vocabularyId":"school"},"content":{"source":"AI","explanation":"通用讲解"}}});
    let saved = call(global.clone()).unwrap();
    assert_eq!(saved["data"]["version"], 1);
    let repeat = catalog
        .study_request(
            &path,
            USER,
            serde_json::from_value(request(global.clone())).unwrap(),
            NOW + 9999,
        )
        .unwrap();
    assert_eq!(repeat, saved);
    let mut conflict = global.clone();
    conflict["input"]["content"]["explanation"] = json!("changed");
    assert!(call(conflict.clone()).is_err());
    conflict["input"]["taskId"] = json!("vl-2");
    assert_eq!(call(conflict).unwrap()["data"]["version"], 2);
    assert!(call(global.clone()).is_err());
    let mut lesson = global;
    lesson["input"]["taskId"] = json!("vl-lesson");
    lesson["input"]["target"] = json!({"kind":"textbook","textbookVocabularyId":"row","documentId":"book","chapterId":"a","vocabularyId":"school"});
    lesson["input"]["content"] =
        json!({"source":"AI","explanation":"本课讲解","quiz":{"prompt":"何？","answer":"学校"}});
    for (key, value) in [
        ("vocabularyId", "wrong"),
        ("chapterId", "b"),
        ("documentId", "other"),
    ] {
        let mut bad = lesson.clone();
        bad["input"]["target"][key] = json!(value);
        assert!(call(bad).is_err());
    }
    let mut invalid = lesson.clone();
    invalid["input"]["content"]["scenarios"] = json!([{"title":"empty","dialogue":[]}]);
    assert!(call(invalid).is_err());
    db.execute_batch("CREATE TRIGGER refuse_receipt BEFORE INSERT ON coach_progress_receipts BEGIN SELECT RAISE(ABORT,'blocked'); END;").unwrap();
    assert!(call(lesson.clone()).is_err());
    assert_eq!(
        count("SELECT learning_version FROM textbook_vocabulary WHERE id='row'"),
        0
    );
    db.execute_batch("DROP TRIGGER refuse_receipt;").unwrap();
    let one = call(lesson.clone()).unwrap();
    assert_eq!(call(lesson.clone()).unwrap(), one);
    assert_eq!(
        count("SELECT learning_version FROM textbook_vocabulary WHERE id='row'"),
        1
    );
    // An unrelated malformed record must never be decoded by a single-word request.
    db.execute(
        "INSERT INTO global_vocabulary(id,user_id,language,word,meaning,created_at)
      VALUES('broken',?1,'ja',X'FF','other','now')",
        [USER],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning)
      VALUES('bad-row','book','b',0,'broken',X'FF');",
    )
    .unwrap();
    let result = call(query).unwrap();
    let entry = &result["data"]["entries"][0];
    assert_eq!(entry["learning"]["explanation"], "changed");
    assert_eq!(entry["sources"][0]["learning"]["explanation"], "本课讲解");
    assert_eq!(entry["sources"][0]["meaning"], "本课学校");
    assert_eq!(count("SELECT COUNT(*) FROM coach_progress_receipts"), 3);
    db.execute_batch("UPDATE documents SET user_id='other' WHERE id='book'")
        .unwrap();
    assert!(call(resolve).unwrap()["data"]["word"].is_null());
    assert!(call(lesson).is_err());
    let words: Vec<_> = (0..50)
        .map(|i| json!({"headword":format!("term{i}")}))
        .collect();
    let ast = json!({"lessons":[{"id":"one","vocabularies":(0..50).map(|i|json!({"kanji":format!("term{i}")})).collect::<Vec<_>>()}]});
    db.execute("INSERT INTO documents(id,user_id,title,language,source_kind,content,ast_json,created_at,updated_at)
      VALUES('legacy',?1,'Test','en','user_import','',?2,'now','now')",rusqlite::params![USER,ast.to_string()]).unwrap();
    let batch = json!({"action":"reading","language":"en","documentId":"legacy","lessonId":"one","terms":words});
    let mut fake = batch.clone();
    fake["terms"][0]["headword"] = json!("fake");
    assert!(call(fake).is_err());
    assert_eq!(call(batch.clone()).unwrap()["data"]["recorded"], 50);
    assert_eq!(call(batch).unwrap()["data"]["skipped"], true);
    assert_eq!(
        count("SELECT COUNT(*) FROM term_occurrences WHERE source='reading'"),
        50
    );
}
