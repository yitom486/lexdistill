use super::*;
use lexdistill_storage::desktop::textbooks::Write;
use std::path::Path;

const USER: &str = "student_web_01";

pub(super) fn progress(catalog: &Catalog, path: &Path, db: &Connection) -> (Value, Value) {
    let record = |doc: &str, lesson: &str, lang: &str, terms: Value, ms: i64| {
        let input = json!({"kind":"recordExposures","documentId":doc,"lessonId":lesson,
            "language":lang,"terms":terms});
        catalog.textbook_write(
            path,
            USER,
            serde_json::from_value::<Write>(input).unwrap(),
            ms,
        )
    };
    let river = json!([{"headword":"river"}]);
    for (doc, lesson, lang) in [
        ("private", "second", "en"),
        ("missing", "second", "en"),
        ("book", "first", "en"),
        ("book", "second", "ja"),
    ] {
        assert!(record(doc, lesson, lang, river.clone(), 0).is_err());
    }
    assert!(record("book", "second", "en", json!([{"headword":"invented"}]), 0).is_err());
    let read = || record("book", "second", "en", river.clone(), 86_399_999).unwrap();
    let (a, b) = std::thread::scope(|scope| {
        let other = scope.spawn(read);
        (read(), other.join().unwrap())
    });
    let (first, next) = if a["skipped"] == true { (b, a) } else { (a, b) };
    assert_eq!(
        first,
        json!({"documentId":"book","lessonId":"second","language":"en","recorded":1,"skipped":false})
    );
    assert_eq!(next["recorded"], 0);
    assert_eq!(next["skipped"], true);
    let raw:String=db.query_row("SELECT json_object('user_id',user_id,'language',language,'term_key',term_key,
        'headword',headword,'reading',reading,'status',status,'exposure_count',exposure_count,
        'lookup_count',lookup_count,'read_count',read_count) FROM encountered_terms WHERE headword='river' AND user_id=?",[USER],|r|r.get(0)).unwrap();
    let seen: Value = serde_json::from_str(&raw).unwrap();
    db.execute("UPDATE encountered_terms SET status='mastered',flashcard_id='linked' WHERE headword='river'",[]).unwrap();
    assert_eq!(
        record("book", "second", "en", river, 86_400_000).unwrap()["recorded"],
        1
    );
    assert!(db.prepare("SELECT 1 FROM encountered_terms WHERE headword='river' AND status='mastered' AND flashcard_id='linked'
        AND read_count=2 AND lookup_count=0 AND exposure_count=2").unwrap().exists([]).unwrap());
    assert_eq!(db.query_row("SELECT count(*) FROM term_occurrences WHERE document_id='book/second' AND source='reading'",[],|r|r.get::<_,i64>(0)).unwrap(),2);
    let words = json!([{"headword":"生","reading":"せい"},{"headword":"生","reading":"なま"}]);
    db.execute_batch(r#"INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,created_at,updated_at)
        VALUES('public-ja','system','Japanese','curriculum_textbook','ja','',
        '{"language":"JA","lessons":[{"id":"jp","vocabularies":[{"kanji":"生","kana":"せい"},{"kanji":"生","kana":"なま"}]}]}','now','now');
        CREATE TRIGGER abort_read BEFORE INSERT ON term_occurrences WHEN NEW.language='ja' AND NEW.term_key LIKE '%なま'
        BEGIN SELECT RAISE(ABORT,'stop'); END;"#).unwrap();
    assert!(record("public-ja", "jp", "ja", words.clone(), 0).is_err());
    assert!(
        !db.prepare("SELECT 1 FROM encountered_terms WHERE headword='生'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    db.execute_batch("DROP TRIGGER abort_read").unwrap();
    assert_eq!(
        record("public-ja", "jp", "ja", words, 0).unwrap()["recorded"],
        2
    );
    // Older structured lessons project content.vocabularies, including missing readings.
    let content: Vec<_> = (0..31)
        .map(|n| json!({"surface":format!("강{n}")}))
        .collect();
    let ast = json!({"language":"KO","lessons":[{"id":"ko","vocabularies":[],"content":{"vocabularies":content}}]});
    db.execute("INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,created_at,updated_at)
        VALUES('korean',?1,'Korean','user_import','ko','',?2,'now','now')",rusqlite::params![USER,ast.to_string()]).unwrap();
    let mut terms: Vec<_> = (0..31)
        .map(|n| json!({"headword":format!("강{n}")}))
        .collect();
    assert!(record("korean", "ko", "ko", json!(terms), 0).is_err());
    terms.pop();
    assert_eq!(
        record("korean", "ko", "ko", json!(terms), 0).unwrap()["recorded"],
        30
    );
    let growth = |doc: &str, chapter: &str| {
        catalog.textbook_read(
            path,
            USER,
            serde_json::from_value(json!({
        "kind":"growth","documentId":doc,"chapterId":chapter}))
            .unwrap(),
            0,
        )
    };
    for doc in ["private", "shared", "missing"] {
        assert!(growth(doc, "second").is_err());
    }
    assert_eq!(growth("book", "first").unwrap()["history"], json!([]));
    let result = growth("book", "second").unwrap();
    assert_eq!(result["documentId"], "book");
    assert_eq!(result["chapterId"], "second");
    assert_eq!(result["summary"]["groups"][0]["samples"], 3);
    db.execute(
        "UPDATE practice_item_attempts SET grading_run_id='missing' WHERE grading_run_id='audit-4'",
        [],
    )
    .unwrap();
    assert!(
        growth("book", "second").is_err(),
        "A missing model audit cannot become an automatic grade"
    );
    db.execute(
        "UPDATE practice_item_attempts SET grading_run_id='audit-4' WHERE grading_run_id='missing'",
        [],
    )
    .unwrap();
    db.execute(
        "UPDATE ai_artifact_runs SET user_id='other' WHERE id='audit-4'",
        [],
    )
    .unwrap();
    assert!(growth("book", "second").is_err());
    db.execute(
        "UPDATE ai_artifact_runs SET user_id=? WHERE id='audit-4'",
        [USER],
    )
    .unwrap();
    db.execute(
        "UPDATE practice_item_attempts SET grading_result_json='{}' WHERE grading_run_id='audit-4'",
        [],
    )
    .unwrap();
    assert!(growth("book", "second").is_err());
    db.execute_batch("
        UPDATE practice_item_attempts SET question_snapshot_json=json_set(question_snapshot_json,'$.chapterId','other') WHERE grading_run_id='audit-4';
        UPDATE practice_plan_runs SET user_id='other' WHERE id IN (SELECT run_id FROM practice_item_attempts WHERE grading_run_id='audit-5');
        UPDATE practice_item_attempts SET question_snapshot_json=json_set(question_snapshot_json,'$.documentId','other') WHERE status='GRADING_FAILED';").unwrap();
    let filtered = growth("book", "second").unwrap();
    assert_eq!(filtered["history"].as_array().unwrap().len(), 4);
    assert_eq!(filtered["summary"]["ungradedAttempts"], 0);
    (seen, result)
}
