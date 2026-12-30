mod common;

use common::{NOW, OWNER, store};
use lexdistill_storage::desktop::textbooks::Request;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

#[test]
fn shelf_titles_exclude_directories_and_only_open_the_selected_visible_book() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("library.db");
    let catalog = store(&path);
    let db = Connection::open(&path).unwrap();
    db.execute("DELETE FROM documents", []).unwrap();
    let manifest =
        json!([{"id":"one","order":1,"title":"Lesson","startPage":1,"endPage":2,"status":"ready"}])
            .to_string();
    let legacy = json!({"id":"edition","title":"Legacy","shortTitle":"L","language":"EN",
        "lessons":[{"id":"first","title":"First lesson","vocabularies":[],"grammarPoints":[],"dialogues":[]}]}).to_string();
    for (id, owner, source, lang, chapters, ast, revision) in [
        (
            "mine",
            OWNER,
            "user_import",
            "en",
            manifest.as_str(),
            legacy.as_str(),
            "2",
        ),
        ("private", "other", "user_import", "en", &manifest, "", "5"),
        (
            "shared",
            "other",
            "curriculum_textbook",
            "ja",
            "",
            &legacy,
            "3",
        ),
        (
            "other-lang",
            OWNER,
            "user_import",
            "ko",
            &manifest,
            &legacy,
            "4",
        ),
        ("broken", OWNER, "user_import", "en", "[", "", "1"),
        ("invalid-legacy", OWNER, "user_import", "en", "", "{}", "6"),
        ("empty", OWNER, "user_import", "en", "", "", "7"),
    ] {
        db.execute("INSERT INTO documents(id,title,user_id,source_kind,language,content,chapters_json,ast_json,created_at,updated_at)
            VALUES(?1,?1,?2,?3,?4,'',?5,?6,?7,?7)",params![id,owner,source,lang,chapters,ast,revision]).unwrap();
    }
    let read = |input: Value| {
        let request = serde_json::from_value::<Request>(input).unwrap();
        catalog.textbook_read(&path, OWNER, request, NOW)
    };
    let titles = read(json!({"kind":"shelfTitles","language":"en"})).unwrap();
    assert_eq!(
        titles,
        json!([
            {"documentId":"shared","title":"Legacy","language":"EN","owned":false,"revision":"3","kind":"legacy"},
            {"documentId":"mine","title":"mine","language":"EN","owned":true,"revision":"2","kind":"stored"},
            {"documentId":"broken","title":"broken","language":"EN","owned":true,"revision":"1","kind":"stored"}
        ])
    );
    let open = |id: &str| read(json!({"kind":"shelfDirectory","documentId":id}));
    for id in ["private", "broken", "empty", "missing", " "] {
        assert!(open(id).is_err(), "{id}");
    }
    let selected = open("mine").unwrap();
    assert_eq!(selected["documentId"], "mine");
    assert_eq!(selected["nodes"][0]["title"], "Lesson");
    let shared = open("shared").unwrap();
    assert_eq!(shared["owned"], false);
    assert_eq!(shared["nodes"][0]["id"], "first");
    db.execute("DELETE FROM documents WHERE id='broken'", [])
        .unwrap();
    let full = read(json!({"kind":"shelf","view":"library"})).unwrap();
    assert_eq!(full[1], shared);
    assert_eq!(full[2], selected);
}
