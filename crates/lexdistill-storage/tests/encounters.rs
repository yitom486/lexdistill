use lexdistill_storage::desktop::{cards::Language, encounters};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "compares the desktop reader with Gateway records"]
fn recent_terms_match_gateway_and_isolate_pending_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let output = dir.path().join("terms.json");
    assert!(
        Command::new("bun")
            .arg("tests/encounters_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let user = "student_web_01";
    let read = |owner, lang, limit| {
        serde_json::to_value(encounters::read(&path, owner, lang, limit).unwrap()).unwrap()
    };
    let mut cases = expected.iter();
    for lang in [Language::En, Language::Ja, Language::Ko] {
        for limit in [0, 2, 50, 101] {
            assert_eq!(&read(user, lang, limit), cases.next().unwrap());
        }
    }
    assert!(cases.next().is_none());
    assert_eq!(
        read("fresh", Language::Ko, 50)["terms"],
        serde_json::json!([])
    );
    assert!(encounters::read(&path, " ", Language::Ja, 50).is_err());
    let mut db = Connection::open(&path).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute(
        "UPDATE encountered_terms SET exposure_count=0 WHERE user_id=?1 AND language='ja'",
        [user],
    )
    .unwrap();
    assert_eq!(read(user, Language::Ja, 50), expected[6]);
    tx.commit().unwrap();
    assert!(encounters::read(&path, user, Language::Ja, 50).is_err());
    assert_eq!(read(user, Language::Ko, 50), expected[10]);
}
