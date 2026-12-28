use super::*;
#[cfg(unix)]
mod agent;
use crate::{gateway_port, GatewaySidecar};
use std::process::Stdio;
use std::time::{Duration, Instant};

#[test]
fn rejects_unrelated_logs_and_expired_writes() {
    let path = Path::new("missing-database");
    let frame = json!({"id":uuid::Uuid::new_v4().to_string(),"expires":1,"input":{
        "userId":"u","cardId":"c","rating":"GOOD","expectedDueAt":"due","expectedReps":0}});
    let line = format!("@review key {frame}");
    assert!(handle(path, &line, "different").is_none());
    assert!(handle(path, &line, "key").unwrap().contains("database"));
    assert!(handle(path, "@review key {}", "key").is_none());
}

fn seed_chapters(path: &Path) {
    use crate::local_review::{catalog, now, OWNER};
    catalog()
        .unwrap()
        .ensure_store(path, OWNER, now().unwrap())
        .unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute(
        "INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
         VALUES('ready-book',?1,'Lesson','en','user_import','',?2,'now','now')",
        rusqlite::params![OWNER,json!([{"id":"one","title":"Unit 1","order":1,
            "status":"ready","startPage":1,"endPage":2}]).to_string()]
    ).unwrap();
    // Both the source and packaged Gateway must expose the saved explanations independently.
    db.execute(
        "INSERT INTO global_vocabulary(id,user_id,language,word,meaning,created_at,learning_json,learning_version)
         VALUES('harbor-word',?1,'en','harbor','港湾','now',?2,1)",
        rusqlite::params![OWNER, json!({"source":"AI","explanation":"可作名词或动词。"}).to_string()],
    ).unwrap();
    db.execute(
        "INSERT INTO textbook_vocabulary(id,document_id,chapter_id,ord,vocabulary_id,meaning,learning_json,learning_version)
         VALUES('harbor-row','ready-book','one',0,'harbor-word','港口',?1,1)",
        [json!({"source":"AI","explanation":"本课指港口。"}).to_string()],
    ).unwrap();
    db.execute("INSERT INTO documents(id,user_id,title,language,source_kind,content,ast_json,created_at,updated_at)
        VALUES('legacy',?1,'Book','en','user_import','',?2,'now','now')",
        rusqlite::params![OWNER, json!({"id":"old","title":"Book","shortTitle":"B","language":"EN","lessons":[
            {"id":"unit","kind":"unit","lessonNumber":1,"title":"Unit","vocabularies":[],"grammarPoints":[],"dialogues":[]},
            {"id":"child","kind":"lesson","lessonNumber":2,"parentId":"unit","title":"Lesson","vocabularies":[],"grammarPoints":[],"dialogues":[]}
        ]}).to_string()]).unwrap();
    db.execute("INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
        SELECT 'foreign','other',title,language,'curriculum_textbook',content,chapters_json,created_at,updated_at
        FROM documents WHERE id='ready-book'", []).unwrap();
    db.execute("INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
        SELECT 'private-book','other',title,language,'user_import',content,chapters_json,created_at,updated_at
        FROM documents WHERE id='ready-book'", []).unwrap();
    for (book, status) in [("current", "processing"), ("finished", "done")] {
        db.execute(
            "INSERT INTO documents(id,user_id,title,language,source_kind,content,chapters_json,created_at,updated_at)
             VALUES(?1,?2,'Lesson','en','user_import','',?3,'now','now')",
            rusqlite::params![book, OWNER, json!([{"id":"one","title":"Unit 1","order":1,
                "status":"pending","startPage":1,"endPage":2}]).to_string()]
        ).unwrap();
        db.execute(
            "INSERT INTO document_imports(id,user_id,document_id,source_kind,filename,status,created_at,updated_at)
             VALUES(?1,?2,?1,'pdf','test.pdf',?3,'now','now')",
            rusqlite::params![book,OWNER,status]
        ).unwrap();
        db.execute(
            "INSERT INTO textbook_chapter_requests(document_id,chapter_id,task_id,input_version,state,attempt_id,attempts,updated_at)
             VALUES(?1,'one',?1,?2,'pending','try1',1,'2026-12-21T03:00:00.000Z')",
            [book, &"a".repeat(64)]
        ).unwrap();
    }
}

#[test]
fn chapter_frames_require_the_private_key_and_a_live_deadline() {
    let frame = json!({"id":uuid::Uuid::new_v4().to_string(),"expires":1,"input":{
        "userId":"student_web_01","documentId":"doc","taskId":"task","chapterId":"one",
        "attemptId":"try1","change":{"state":"pending","maxAttempts":2}}});
    let line = format!("@review key {frame}");
    let path = Path::new("missing-database");
    assert!(handle(path, &line, "incorrect").is_none());
    assert!(handle(path, &line, "key").unwrap().contains("database"));
    let injected = line.replace("\"maxAttempts\":2", "\"maxAttempts\":2,\"path\":\"other\"");
    assert!(handle(path, &injected, "key").is_none());
}

#[test]
fn import_read_rejects_mixed_frames_and_bounds_the_reply() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    seed_chapters(&path);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute(
        "INSERT INTO textbook_articles(id,document_id,chapter_id,ord,text,source)
        VALUES('large','ready-book','one',0,?1,'TEXTBOOK')",
        ["书".repeat(710_000)],
    )
    .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let mut frame = json!({"id":id,"expires":crate::local_review::now().unwrap()+4000,
        "input":{"userId":OWNER,"operation":"readChapter","documentId":"ready-book","chapterId":"one"}});
    let line = format!("@review key {frame}");
    assert!(handle(&path, &line, "wrong").is_none());
    let answer = handle(&path, &line, "key").unwrap();
    assert!(answer.len() < 200 && answer.contains("tooLarge") && answer.contains(&id));
    frame["input"]["taskId"] = json!("injected");
    assert!(handle(&path, &format!("@review key {frame}"), "key").is_none());
}

#[test]
fn oversized_draft_receipt_does_not_claim_the_write_was_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cards.db");
    seed_chapters(&path);
    let db = rusqlite::Connection::open(&path).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let draft = json!({"language":"en","headword":"large","meanings":["x".repeat(2*1024*1024-420)],"source":"agent"});
    let frame = json!({"id":id,"expires":crate::local_review::now().unwrap()+4000,
        "input":{"userId":OWNER,"operation":"studyCards","query":{"action":"propose","drafts":[draft]}}});
    let line = format!("@review key {frame}");
    assert!(line.len() < 2 * 1024 * 1024);
    let answer = handle(&path, &line, "key").unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM card_drafts WHERE headword='large'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert!(answer.len() < 200 && answer.contains("database") && answer.contains(&id));
}

fn exercise(binary: Option<std::ffi::OsString>) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let session = |id: &str, who: &str, lane: &str, archived: bool, at: i64| {
        json!({
           "acpSessionId":id,"userId":who,"lane":lane,"runtimeId":"codex-native","archived":archived,
           "title":id,"preview":"hello","createdAt":1,"updatedAt":at,
           "turns":[{"role":"user","text":"one","at":1},{"role":"assistant","text":"done","at":2}]
        })
    };
    let mut previous = session("previous", OWNER, "coach", false, 2);
    previous["turns"] = json!(vec![
        json!({"role":"user","text":"\u{1}".repeat(4000),"at":1});
        100
    ]);
    std::fs::write(root.join("ledger.json"),json!({"version":1,"conversations":[
       session("coach",OWNER,"coach",false,3), previous,
       session("foreign","another","coach",false,4),session("tutor",OWNER,"learning",false,5),session("hidden",OWNER,"coach",true,6)
    ]}).to_string()).unwrap();
    let path = root.join("学习.db");
    seed_chapters(&path);
    let port = gateway_port::pick_gateway_port().unwrap().to_string();
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gateway/scripts/check-desktop-review.ts");
    let source = binary.is_none();
    let mut command = if let Some(bin) = binary {
        Command::new(bin)
    } else {
        let mut cmd = Command::new("bun");
        cmd.arg(&script).arg("--source");
        cmd
    };
    let key = configure(&mut command);
    let mut child = command
        .current_dir(root)
        .env("GATEWAY_PORT", &port)
        .env("LEXDISTILL_DB", &path)
        .env("LEXDISTILL_RUNTIME_DIR", root.join("runtime"))
        .env("HOME", root)
        .env("USERPROFILE", root)
        .env("ACP_DATA_DIR", root.join("acp"))
        .env("LEXDISTILL_ACP_LEDGER_PATH", root.join("ledger.json"))
        .env("NODE_ENV", "test")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let sidecar = GatewaySidecar::new(child);
    listen(stdout, &sidecar.child, path.clone(), key);
    let mut driver = if source {
        None
    } else {
        Some(
            Command::new("bun")
                .arg(&script)
                .current_dir(root)
                .env("GATEWAY_PORT", port)
                .spawn()
                .unwrap(),
        )
    };
    let deadline = Instant::now() + Duration::from_secs(40);
    let status = loop {
        let status = if let Some(client) = driver.as_mut() {
            client.try_wait().unwrap()
        } else {
            sidecar
                .child
                .lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .try_wait()
                .unwrap()
        };
        if let Some(s) = status {
            break s;
        }
        if Instant::now() > deadline {
            if let Some(client) = driver.as_mut() {
                let _ = client.kill();
                let _ = client.wait();
            }
            panic!("desktop review timed out")
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    sidecar.shutdown();
    assert!(status.success());
    let db = rusqlite::Connection::open(&path).unwrap();
    if source {
        // The Gateway has exited. Reopen the same SQLite file through the
        // offline reader and verify every asset family survived the handoff.
        let read = catalog()
            .unwrap()
            .textbook_read(
                &path,
                OWNER,
                lexdistill_storage::desktop::textbooks::Request::Chapter {
                    document_id: "parity".into(),
                    node_id: "a".into(),
                },
                crate::local_review::now().unwrap(),
            )
            .unwrap();
        assert_eq!(
            read["counts"],
            json!({
                "lines":2, "vocabularies":1, "knowledgePoints":1, "exercises":2
            })
        );
        assert_eq!(read["document"]["materials"][0]["text"], "问候");
        assert_eq!(read["document"]["sentences"][0]["source"], "AI");
        assert_eq!(read["document"]["exercises"][1]["gradingNotes"], "符合语境");
    }
    let stored = |id: &str| {
        db.query_row(
            "SELECT r.state, r.attempts, i.status FROM textbook_chapter_requests r
         JOIN document_imports i ON r.task_id=i.id WHERE i.id=?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .unwrap()
    };
    assert_eq!(
        stored("current"),
        (
            "abandoned".into(),
            if source { 2 } else { 1 },
            "failed".into()
        )
    );
    assert_eq!(stored("finished"), ("pending".into(), 1, "done".into()));
    assert_eq!(
        lexdistill_storage::replay::verify_reviews(&path, "rc3_user").unwrap(),
        2
    );
}

#[test]
#[ignore = "requires Bun with frozen dependencies"]
fn source_gateway_http_and_mcp() {
    exercise(None)
}

#[test]
#[ignore = "requires the compiled gateway path"]
fn compiled_gateway_http() {
    exercise(Some(std::env::var_os("LEXDISTILL_TEST_GATEWAY").unwrap()))
}
