use super::*;

pub(super) fn check(catalog: &Catalog, path: &std::path::Path, books: &Value) -> Value {
    let read = |request: Value| {
        catalog.textbook_read(
            path,
            "student_web_01",
            serde_json::from_value(request).unwrap(),
            0,
        )
    };
    let book = |id: &str| read(json!({"kind":"book","documentId":id}));
    let shelf = || read(json!({"kind":"shelf"})).unwrap();
    let list = shelf();
    let ids: Vec<_> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["documentId"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["book", "shared", "legacy"]);
    for (i, id) in ids.iter().enumerate() {
        assert_eq!(book(id).unwrap(), books[i]);
        assert_eq!(list[i]["owned"], books[i]["owned"]);
    }
    for id in ["private", "missing", "broken", "news", " "] {
        assert!(book(id).is_err());
    }
    assert_eq!(list[0]["id"], "book");
    assert_eq!(list[0]["language"], "EN");
    assert_eq!(list[2]["id"], "old");
    assert_eq!(list[2]["nodes"][1]["parentId"], "unit");
    assert!(!list.to_string().contains("river"));
    for view in ["listening", "preview"] {
        let items = read(json!({"kind":"shelf","view":view})).unwrap();
        assert_eq!(items[0]["matches"], json!(["second"]));
        assert_eq!(items[1]["matches"], json!([]));
    }
    let lesson =
        |id: &str, node: &str| read(json!({"kind":"readLesson","documentId":id,"nodeId":node}));
    let stats = |id: &str| read(json!({"kind":"lessonStats","documentId":id}));
    let first = lesson("book", "first").unwrap();
    let second = lesson("book", "second").unwrap();
    let public = lesson("shared", "second").unwrap();
    let legacy = lesson("legacy", "child").unwrap();
    assert_eq!(public["document"]["owned"], false);
    assert_eq!(second["document"]["owned"], true);
    assert_eq!(second["document"]["articles"], books[0]["articles"]);
    assert_eq!(
        second["document"]["chapters"],
        json!([books[0]["chapters"][1]])
    );
    assert_eq!(first["document"]["articles"], json!([]));
    assert_eq!(
        legacy["document"]["ast"]["lessons"],
        json!([books[2]["ast"]["lessons"][1]])
    );
    assert_eq!(stats("shared").unwrap()["items"], json!([]));
    for id in ["private", "missing", " ", "news"] {
        assert!(lesson(id, "first").is_err());
        assert!(stats(id).is_err());
    }
    for node in ["missing", " "] {
        assert!(lesson("book", node).is_err());
        assert!(lesson("legacy", node).is_err());
    }
    let totals = stats("book").unwrap();
    assert_eq!(
        totals["items"],
        json!([{"chapterId":"second","vocabulary":1,"grammar":1,
        "articles":1,"sentences":1,"exercises":2,"material":true}])
    );
    let tasks = |id: &str| read(json!({"kind":"importProgress","documentId":id}));
    let progress = tasks("book").unwrap();
    assert_eq!(
        progress,
        json!({"documentId":"book","tasks":[
            {"lessonId":"first","title":"First stop","startPage":1,"endPage":3,"status":"pending"},
            {"lessonId":"second","title":"River walk","startPage":4,"endPage":null,"status":"ready"}
        ]})
    );
    for id in ["private", "shared", "missing", " "] {
        assert!(tasks(id).is_err());
    }
    assert_eq!(tasks("legacy").unwrap()["tasks"], json!([]));
    let db = Connection::open(path).unwrap();
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].id','second') WHERE id='book'",[]).unwrap();
    assert!(tasks("book").is_err());
    assert!(lesson("book", "second").is_err());
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].id','first') WHERE id='book'",[]).unwrap();
    // A single-lesson read must not decode nested payloads belonging to a sibling.
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[1].tocEntries',json(?)) WHERE id='book'",
        [format!("{}0{}", "[".repeat(140), "]".repeat(140))]).unwrap();
    assert_eq!(lesson("book", "first").unwrap(), first);
    assert_eq!(tasks("book").unwrap(), progress);
    assert!(lesson("book", "second").is_err());
    db.execute(
        "UPDATE documents SET chapters_json=? WHERE id='book'",
        [books[0]["chapters"].to_string()],
    )
    .unwrap();
    db.execute(
        "UPDATE textbook_articles SET text=?1 WHERE document_id='book'",
        ["A".repeat(1024 * 1024)],
    )
    .unwrap();
    let expanded = read(json!({"kind":"books"})).unwrap();
    let bytes = |data: &Value| serde_json::to_vec(data).unwrap().len();
    assert_eq!(shelf(), list);
    assert_eq!(lesson("book", "first").unwrap(), first);
    assert_eq!(stats("book").unwrap(), totals);
    eprintln!(
        "first chapter bytes {} / book {} / expanded book {}",
        bytes(&first),
        bytes(&books[0]),
        bytes(&expanded[0])
    );
    assert!(bytes(&expanded) > 1_048_576);
    eprintln!(
        "shelf bytes {} / full {} / full with extra 1 MiB article {}",
        bytes(&list),
        bytes(books),
        bytes(&expanded)
    );
    db.execute(
        "UPDATE textbook_articles SET text=?1 WHERE document_id='book'",
        [books[0]["articles"][0]["text"].as_str().unwrap()],
    )
    .unwrap();
    // Large historical imports keep all lessons in one SQLite column. Only the
    // selected root's body belongs in the reader response.
    let previous: String = db
        .query_row(
            "SELECT ast_json FROM documents WHERE id='legacy'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let old_stats = stats("legacy").unwrap();
    assert_eq!(old_stats["items"][1]["reader"]["dialogues"], 1);
    db.execute("UPDATE documents SET ast_json=json_set(ast_json,'$.lessons[0].passageMd',?1) WHERE id='legacy'",
        ["B".repeat(1024 * 1024)]).unwrap();
    assert_eq!(lesson("legacy", "child").unwrap(), legacy);
    assert_eq!(stats("legacy").unwrap(), old_stats);
    eprintln!(
        "legacy child bytes {} / expanded legacy book {}",
        bytes(&legacy),
        bytes(&book("legacy").unwrap())
    );
    db.execute("UPDATE documents SET ast_json=json_set(ast_json,'$.lessons[0].id','child') WHERE id='legacy'",[]).unwrap();
    assert!(lesson("legacy", "child").is_err());
    db.execute(
        "UPDATE documents SET ast_json=?1 WHERE id='legacy'",
        [previous],
    )
    .unwrap();
    let listening = read(json!({"kind":"shelf","view":"listening"})).unwrap();
    json!({"reads":[first,second,public,legacy],"totals":totals,"library":list,"listening":listening,"preview":read(json!({"kind":"shelf","view":"preview"})).unwrap()})
}
