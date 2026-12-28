#[path = "textbooks/annotations.rs"]
mod annotations;
#[path = "textbooks/checkpoints.rs"]
mod checkpoints;
#[path = "textbooks/coach.rs"]
mod coach;
#[path = "textbooks/import_reads.rs"]
mod import_reads;
#[path = "textbooks/imports.rs"]
mod imports;
#[path = "textbooks/inspection.rs"]
mod inspection;
#[path = "textbooks/lesson.rs"]
mod lesson;
#[path = "textbooks/objective.rs"]
mod objective;
#[path = "textbooks/outline.rs"]
mod outline;
#[path = "textbooks/progress.rs"]
mod progress;
#[path = "textbooks/requests.rs"]
mod requests;
#[path = "textbooks/shelf.rs"]
mod shelf;
#[path = "textbooks/study.rs"]
mod study;
#[path = "textbooks/writes.rs"]
mod writes;
use lexdistill_storage::desktop::{catalog::Catalog, textbooks::Request};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};
use writes::writes;

#[test]
#[ignore = "compares desktop snapshots with the gateway repository and saved-content route"]
fn desktop_textbooks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("expected.json");
    let actual = dir.path().join("actual.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let fixture = || {
        let mut command = Command::new("bun");
        command
            .arg("tests/textbooks_reference.ts")
            .arg(&path)
            .arg(&reference);
        command
    };
    assert!(fixture().status().unwrap().success());
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    let read = |request| catalog.textbook_read(&path, "student_web_01", request, 0);
    let position = |id: &str| {
        read(Request::Position {
            document_id: id.into(),
        })
    };
    let chapter = |id: &str, node: &str| {
        read(Request::Chapter {
            document_id: id.into(),
            node_id: node.into(),
        })
    };
    let slots = |id: &str| {
        read(Request::Slots {
            document_id: id.into(),
        })
    };
    let annotations = |id: &str| {
        read(Request::Annotations {
            document_id: id.into(),
        })
    };
    for id in ["book", "shared", "legacy", "private", "missing"] {
        assert_eq!(
            slots(id).unwrap(),
            json!({"documentId":id,"slots":expected[id]["slots"]})
        );
        assert_eq!(
            annotations(id).unwrap(),
            json!({"documentId":id,"annotations":expected[id]["annotations"]})
        );
    }
    assert_eq!(slots("private").unwrap()["slots"], json!([]));
    assert_eq!(slots("shared").unwrap()["slots"][1]["hasPassage"], false);
    assert_eq!(slots("book").unwrap()["slots"][1]["hasPassage"], true);
    assert_eq!(
        annotations("shared").unwrap()["annotations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(annotations("book").unwrap()["annotations"][0]["id"], "new");
    assert!(slots(" ").is_err());
    assert!(annotations("").is_err());
    let books = read(Request::Books).unwrap();
    assert!(!books.to_string().contains("Secret"));
    let shelf = shelf::check(&catalog, &path, &books);
    assert!(chapter("private", "first").is_err());
    assert!(chapter("shared", "first").is_err());
    assert!(chapter("book", "absent").is_err());
    assert!(chapter("legacy", "absent").is_err());
    assert_eq!(position(" book ").unwrap()["locator"], expected["locator"]);
    assert_eq!(
        position("shared").unwrap(),
        json!({"documentId":"shared","locator":null})
    );
    assert!(position(" ").is_err());
    let db = Connection::open(&path).unwrap();
    coach::check(&catalog, &path, &db);
    study::check(&catalog, &path, &db);
    let (seen, growth) = progress::progress(&catalog, &path, &db);
    let results = json!({"seen":seen,"growth":growth,"books":books,"shelf":shelf,"second":chapter("book","second").unwrap(),
        "first":chapter("book","first").unwrap(),"child":chapter("legacy","child").unwrap()});
    fs::write(&actual, serde_json::to_vec(&results).unwrap()).unwrap();
    assert!(fixture().arg(actual).status().unwrap().success());
    annotations::check(&catalog, &path, &db);
    writes(&catalog, &path, &db);

    db.execute("DELETE FROM textbook_articles WHERE document_id='book'", [])
        .unwrap();
    assert_eq!(slots("book").unwrap()["slots"][1]["hasPassage"], true);
    db.execute(
        "DELETE FROM textbook_sentences WHERE document_id='book'",
        [],
    )
    .unwrap();
    assert_eq!(slots("book").unwrap()["slots"][1]["hasPassage"], false);
    db.execute("UPDATE reading_positions SET locator='{'", [])
        .unwrap();
    assert_eq!(position("book").unwrap()["locator"], json!({}));
    db.execute("UPDATE documents SET chapters_json=json_remove(chapters_json,'$[0].startPage') WHERE id='book'",[]).unwrap();
    assert!(slots("book").is_err());
    db.execute("UPDATE documents SET chapters_json='[' WHERE id='book'", [])
        .unwrap();
    assert!(slots("book").is_err());
    assert_eq!(
        annotations("book").unwrap()["annotations"][0]["quote"],
        "river"
    );
    assert!(read(Request::Books).is_err());
    // A malformed sibling must not block a direct read of another visible book.
    assert!(
        read(Request::Book {
            document_id: "shared".into()
        })
        .is_ok()
    );
    assert!(chapter("book", "first").is_err());
}
