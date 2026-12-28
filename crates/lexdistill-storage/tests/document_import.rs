#![cfg(feature = "documents")]
use lexdistill_storage::desktop::{
    catalog::Catalog,
    textbooks::{DocumentImport, Request},
};
use rusqlite::Connection;
use serde_json::Value;
use std::{fs, path::Path, process::Command};

const OWNER: &str = "student_web_01";
const NOW: i64 = 1798300800000;
const REQUEST: &str = "3577b521-32ba-444b-9dfc-f2620964be86";
const RETRY: &str = "fcfbc82a-5b00-4ea1-a94f-608c889bcc8d";
const WEB: &str = "a304265e-cae8-4070-82bd-251793323a17";
const R0: usize = 78 + 4 * 8;

// Two text records, split inside a multibyte character, then an unrelated record.
fn mobi(body: &[u8], legacy: bool) -> Vec<u8> {
    let first = R0 + 16 + 232;
    let mut data = vec![0; first];
    data[60..68].copy_from_slice(b"BOOKMOBI");
    data[76..78].copy_from_slice(&4u16.to_be_bytes());
    let split = body.iter().position(|b| *b >= 128).unwrap_or(2) + 1;
    for (n, pos) in [R0, first, first + split, first + body.len()]
        .into_iter()
        .enumerate()
    {
        data[78 + 8 * n..82 + 8 * n].copy_from_slice(&(pos as u32).to_be_bytes());
    }
    let h = &mut data[R0..];
    h[..2].copy_from_slice(&1u16.to_be_bytes());
    h[4..8].copy_from_slice(&(body.len() as u32).to_be_bytes());
    h[8..10].copy_from_slice(&2u16.to_be_bytes());
    h[10..12].copy_from_slice(&4096u16.to_be_bytes());
    h[16..20].copy_from_slice(b"MOBI");
    h[20..24].copy_from_slice(&232u32.to_be_bytes());
    h[24..28].copy_from_slice(&2u32.to_be_bytes());
    let offset = if legacy { 44 } else { 28 };
    h[offset..offset + 4].copy_from_slice(&65001u32.to_be_bytes());
    data.extend(body);
    data.extend(b"UNRELATED IMAGE");
    data
}

fn pick(p: &Path, id: &str) -> DocumentImport {
    DocumentImport::from_file(p, id.into()).unwrap()
}

#[test]
fn rejects_unsupported_and_malformed_documents_before_writing() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("bad.MOBI");
    let fail = |p: &Path, reason: &str| {
        let message = DocumentImport::from_file(p, REQUEST.into())
            .err()
            .expect("expected rejection")
            .to_string();
        assert!(
            message.contains(reason),
            "{message} should contain {reason}"
        );
        assert!(!message.contains(dir.path().to_str().unwrap()));
    };
    let good = mobi(b"Some plain text.", false);
    for (at, bytes, why) in [
        (60, b"FAKE".as_slice(), "MOBI"),
        (78, &[0, 0, 0, 1], "记录"),
        (86, &[255; 4], "记录"),
        (R0, &[0, 2], "压缩"),
        (R0, &[0x44, 0x48], "压缩"),
        (R0 + 12, &[0, 1], "加密"),
        (R0 + 168, &[0, 0, 0, 1], "加密"),
        (R0 + 242, &[0, 2], "附加记录"),
        (R0 + 36, &[0, 0, 0, 8], "KF8"),
        (R0 + 28, &[0, 0, 0, 3], "编码"),
        (R0 + 4, &[0, 0, 1, 0], "长度"),
        (R0 + 8, &[0, 9], "记录"),
    ] {
        let mut bad = good.clone();
        bad[at..at + bytes.len()].copy_from_slice(bytes);
        fs::write(&p, bad).unwrap();
        fail(&p, why);
    }
    for cut in [0, 70, 78, 92, 106, R0 + 33, good.len() - 20] {
        fs::write(&p, &good[..cut]).unwrap();
        fail(&p, "MOBI");
    }
    fs::write(&p, mobi(b"text\xffend", false)).unwrap();
    fail(&p, "编码");
    fs::File::create(&p)
        .unwrap()
        .set_len(100 * 1024 * 1024 + 1)
        .unwrap();
    fail(&p, "100 MB");
    fail(&dir.path().join("bad.azw3"), "AZW3");
    fail(&dir.path().join("book.pdf"), "PDF");
    fail(Path::new("relative.mobi"), "本机");
    fail(&dir.path().join("bad.db"), "格式");
    #[cfg(unix)]
    {
        let link = dir.path().join("link.azw");
        std::os::unix::fs::symlink(&p, &link).unwrap();
        fail(&link, "普通文件");
    }
}

#[test]
fn webpage_receipts_and_content_are_bounded_before_writing() {
    let plain = "😀".repeat(90);
    let web = |host: &str, raw: &str| DocumentImport::from_web(host, raw, true, WEB.into());
    assert!(web("example.org", &plain).is_ok());
    assert!(web("example.org", &"😀".repeat(89)).is_err());
    for host in [
        "",
        "a/b",
        "a@b",
        "a?token",
        "bad_host",
        "a\0b",
        &"a".repeat(254),
    ] {
        assert!(web(host, &plain).is_err(), "invalid receipt host: {host}");
    }
    assert!(web("example.org", &"a".repeat(5 * 1024 * 1024 + 1)).is_err());
    let deep = "<div>".repeat(120) + &plain + &"</div>".repeat(120);
    assert!(DocumentImport::from_web("example.org", &deep, false, WEB.into()).is_err());
}

#[test]
fn webpages_require_real_content() {
    let bad = format!(
        "<html><title>Title</title><script>{}</script><p>Short.</p></html>",
        "useless ".repeat(100)
    );
    assert!(DocumentImport::from_web("example.org", &bad, false, WEB.into()).is_err());
    assert!(DocumentImport::from_web("example.org", "tiny", true, WEB.into()).is_err());
    assert!(DocumentImport::from_web("example.org", &"ab".repeat(100), true, WEB.into()).is_ok());
}

#[test]
#[ignore = "real SQLite transaction and controlled Gateway comparison"]
fn import_paths_mobi_and_article() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path();
    let file = dir.join("Short.mobi");
    let body = "# 第一課\nA: いらっしゃい。\n# 第二課\nB: ありがとう。";
    fs::write(&file, mobi(body.as_bytes(), true)).unwrap();
    let paragraph = "For this lesson, we walk through the town before school. ".repeat(6);
    let html = format!(
        "<html><head><title>Walks</title></head><body><nav>Skip menu</nav><article><p>{paragraph}</p></article><script>filtered()</script></body></html>"
    );
    fs::write(dir.join("article.html"), &html).unwrap();
    let meta = dir.join("catalog.json");
    for (script, arg) in [
        (
            "../../apps/desktop/scripts/review-catalog.ts",
            meta.as_path(),
        ),
        ("tests/document_import_reference.ts", dir),
    ] {
        assert!(
            Command::new("bun")
                .arg(script)
                .arg(arg)
                .status()
                .unwrap()
                .success()
        );
    }
    let reference: Value =
        serde_json::from_slice(&fs::read(dir.join("reference.json")).unwrap()).unwrap();
    let catalog = Catalog::decode(&fs::read(meta).unwrap()).unwrap();
    let path = dir.join("initial.db");
    let db = Connection::open(&path).unwrap();
    let save = |book| catalog.import_document(&path, OWNER, book, NOW);
    let books = || {
        catalog
            .textbook_read(&path, OWNER, Request::Books, NOW)
            .unwrap()
    };
    let read = |r: &Value| {
        books()
            .as_array()
            .unwrap()
            .iter()
            .find(|book| book["id"] == r["documentId"])
            .unwrap()
            .clone()
    };
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let totals = || ["documents", "document_imports", "content_segments"].map(count);
    let before = totals();
    db.execute_batch("CREATE TRIGGER fail_record BEFORE INSERT ON document_imports BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(save(pick(&file, REQUEST)).is_err());
    assert_eq!(totals(), before);
    db.execute_batch("DROP TRIGGER fail_record").unwrap();
    let r = save(pick(&file, REQUEST)).unwrap();
    assert_eq!(r["title"], "Short");
    assert_eq!(r["language"], "ja");
    assert_eq!(r["lessons"], 2);
    let book = read(&r);
    assert_eq!(book["textImport"]["kind"], "mobi");
    assert_eq!(book["ast"]["publisher"], reference["publisher"]);
    for i in 0..2 {
        let lesson = &book["ast"]["lessons"][i];
        assert_eq!(
            lesson["dialogues"],
            reference["book"]["lessons"][i]["dialogues"]
        );
        assert_eq!(lesson["title"], reference["book"]["lessons"][i]["title"]);
    }
    let summary = |r: &Value| {
        db.query_row(
            "SELECT content FROM documents WHERE id=? AND user_id=?",
            [r["documentId"].as_str().unwrap(), OWNER],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(summary(&r), reference["content"]);
    let once = totals();
    fs::write(&file, mobi(body.as_bytes(), false)).unwrap();
    assert_eq!(save(pick(&file, RETRY)).unwrap()["taskId"], r["taskId"]);
    fs::write(&file, mobi(b"A different story.", false)).unwrap();
    assert!(save(pick(&file, REQUEST)).is_err());
    assert_eq!(totals(), once);
    let azw = dir.join("English.AZW");
    let mut raw = mobi(
        b"<html><head><title>Skip</title></head><body><p>Caf\xe9 is open.</p><script>bad()</script></body></html>",
        false,
    );
    raw[R0 + 28..R0 + 32].copy_from_slice(&1252u32.to_be_bytes());
    fs::write(&azw, raw).unwrap();
    let azw = save(pick(&azw, RETRY)).unwrap();
    assert!(summary(&azw).contains("Café is open."));
    assert!(!summary(&azw).contains("bad()"));
    let web =
        |id: &str| DocumentImport::from_web("93.184.216.34", &html, false, id.to_owned()).unwrap();
    let article = save(web(WEB)).unwrap();
    assert_eq!(article["title"], "Walks");
    assert_eq!(article["filename"], "网页-93.184.216.34");
    assert_eq!(summary(&article), reference["article"]["markdown"]);
    assert_eq!(read(&article)["textImport"]["kind"], "url");
    assert_eq!(save(web(REQUEST)).unwrap()["taskId"], article["taskId"]);
    let txt = dir.join("Short.md");
    fs::write(&txt, body).unwrap();
    let text = save(pick(&txt, REQUEST)).unwrap();
    assert_eq!(read(&text)["textImport"]["kind"], "text");
    let record: (String, String) = db
        .query_row(
            "SELECT status, source_kind FROM document_imports WHERE id=?",
            [article["taskId"].as_str().unwrap()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(record, ("done".to_owned(), "url".to_owned()));

    let sentence = "Learning English is fun. ".repeat(600);
    let long = sentence.clone() + &"x".repeat(6000);
    let excerpt = DocumentImport::from_web("example.org", &long, true, RETRY.into()).unwrap();
    let saved = save(excerpt).unwrap();
    let book = read(&saved);
    let lines = book["ast"]["lessons"][0]["dialogues"].as_array().unwrap();
    assert_eq!(lines.last().unwrap()["japanese"], sentence.trim());
}
