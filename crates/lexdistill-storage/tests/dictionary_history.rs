use lexdistill_storage::desktop::{cards::Language, dictionary_history};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "replays Gateway dictionary history in a temporary store"]
fn history_matches_gateway_and_reads_only_committed_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let output = dir.path().join("history.json");
    assert!(
        Command::new("bun")
            .arg("tests/dictionary_history_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let user = "student_web_01";
    let read = |lang, limit| {
        serde_json::to_value(dictionary_history::read(&path, user, lang, limit).unwrap()).unwrap()
    };
    let mut db = Connection::open(&path).unwrap();
    let count = |db: &Connection| {
        db.query_row("SELECT count(*) FROM dictionary_search_history", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let before = count(&db);
    let mut cases = expected.iter();
    for lang in [Language::En, Language::Ja, Language::Ko] {
        for limit in [0, 2, 8, 20, 101] {
            assert_eq!(&read(lang, limit), cases.next().unwrap());
        }
    }
    assert!(cases.next().is_none());
    assert_eq!(count(&db), before);
    assert!(dictionary_history::read(&path, " ", Language::En, 8).is_err());
    let japanese = read(Language::Ja, 8);
    let tx = db.transaction().unwrap();
    tx.execute(
        "UPDATE dictionary_search_history SET hit_count=-1 WHERE user_id=?1 AND language='ja'",
        [user],
    )
    .unwrap();
    assert_eq!(read(Language::Ja, 8), japanese);
    tx.commit().unwrap();
    assert!(dictionary_history::read(&path, user, Language::Ja, 8).is_err());
    assert_eq!(read(Language::En, 8), expected[2]);
}
