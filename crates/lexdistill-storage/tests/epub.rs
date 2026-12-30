#![cfg(feature = "epub")]
mod common;
use common::{NOW, OWNER};
use lexdistill_storage::desktop::textbooks::{EpubImport, Request};
use rusqlite::Connection;
use serde_json::Value;
use std::{fs, io::Write, path::Path};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const REQUEST: &str = "3577b521-32ba-444b-9dfc-f2620964be86";
const NEXT: &str = "fcfbc82a-5b00-4ea1-a94f-608c889bcc8d";
const OPF: &str = r#"<package xmlns:dc="http://purl.org/dc/elements/1.1/">
<metadata><dc:title>Short Stories</dc:title></metadata><manifest>
<item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
<item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="nav" href="info/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
</manifest><spine toc="toc"><itemref idref="cover" linear="no"/><itemref idref="nav"/>
<itemref idref="two"/><itemref idref="one"/></spine></package>"#;
const NCX: &str = r#"<ncx><navMap><navPoint><navLabel><text>第二章</text></navLabel>
<content src="one.xhtml"/><navPoint><navLabel><text>重复</text></navLabel>
<content src="two.xhtml#aside"/></navPoint></navPoint>
<navPoint><navLabel><text>第一章</text></navLabel><content src="two.xhtml"/></navPoint></navMap></ncx>"#;
const NAV: &str = r#"<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc">
<a href="../one.xhtml">Home</a><a href="../two.xhtml#x">An <b>outing</b></a></nav></body></html>"#;
const CHAPTER: &str = r#"<!DOCTYPE html><html><head><title>Ignore</title></head><body>
<style>p{}</style><p>A: Hello &amp; <i>welcome</i>!<br/>B: Nice&nbsp;day.</p><script>hidden</script></body></html>"#;

fn write(path: &Path, opf: &str, chapter: &str, extra: &[(&str, &str)]) {
    let mut out = ZipWriter::new(fs::File::create(path).unwrap());
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for &(name,body) in [
        ("mimetype", "application/epub+zip"),
        ("META-INF/container.xml",r#"<container><rootfiles><rootfile full-path="Books/content.opf"/></rootfiles></container>"#),
        ("Books/content.opf",opf),
        ("Books/info/nav.xhtml",NAV),
        ("Books/cover.xhtml","<html><p>Cover</p></html>"),
        ("Books/one.xhtml","<html><body><p>さようなら。</p></body></html>"),
        ("Books/two.xhtml",chapter),
    ].iter().chain(extra){
        out.start_file(name,opts).unwrap();
        out.write_all(body.as_bytes()).unwrap();
    }
    out.finish().unwrap();
}

#[test]
fn refuses_unsafe_incomplete_or_oversized_ebooks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("book.epub");
    let check = |reason: &str| {
        let msg = EpubImport::from_file(&path, REQUEST.into())
            .err()
            .expect("expected rejection")
            .to_string();
        assert!(msg.contains(reason), "{reason} missing: {msg}");
        assert!(!msg.contains(dir.path().to_str().unwrap()));
    };
    fs::write(&path, "not an archive").unwrap();
    check("EPUB");
    fs::File::create(&path)
        .unwrap()
        .set_len(100 * 1024 * 1024 + 1)
        .unwrap();
    check("100 MB");
    let nav_only = OPF.replace("application/x-dtbncx+xml", "unused");
    for name in ["../escape", "/abs", r"Books\one.xhtml", "C:/file"] {
        write(&path, &nav_only, CHAPTER, &[(name, "x")]);
        check("路径");
    }
    write(
        &path,
        &nav_only,
        CHAPTER,
        &[("META-INF/encryption.xml", "<encryption/>")],
    );
    check("加密");
    for url in [
        "../../secret",
        "%2e%2e/%2e%2e/secret",
        "https://example.org/read",
        "file:///test",
        "/abs",
    ] {
        write(&path, &nav_only.replace("two.xhtml", url), CHAPTER, &[]);
        check("路径");
    }
    write(
        &path,
        &nav_only.replace("two.xhtml", "gone.xhtml"),
        CHAPTER,
        &[],
    );
    check("缺失");
    write(&path, &nav_only, "<html><p>broken</html>", &[]);
    check("XML");
    write(
        &path,
        &nav_only,
        r#"<!DOCTYPE html [<!ENTITY a "x">]><html><p>&a;</p></html>"#,
        &[],
    );
    check("实体");
    write(&path, &nav_only, &"a".repeat(8 * 1024 * 1024 + 1), &[]);
    check("解压");
    write(
        &path,
        &nav_only,
        &format!("<html><p>{}</p></html>", "a".repeat(2 * 1024 * 1024)),
        &[],
    );
    check("正文");
    let repeated = nav_only.replace(
        r#"<itemref idref="two"/>"#,
        &r#"<itemref idref="two"/>"#.repeat(201),
    );
    write(&path, &repeated, CHAPTER, &[]);
    check("200");
    let repeated = nav_only.replace(
        r#"<itemref idref="two"/>"#,
        &r#"<itemref idref="two"/>"#.repeat(5),
    );
    write(
        &path,
        &repeated,
        &format!(
            "<html><!--{}--><p>Hi</p></html>",
            "a".repeat(7 * 1024 * 1024)
        ),
        &[],
    );
    check("解压");
    let deep = format!(
        "<html>{}Hello{}</html>",
        "<span>".repeat(66),
        "</span>".repeat(66)
    );
    write(&path, &nav_only, &deep, &[]);
    check("嵌套");
}

#[test]
fn imports_in_spine_order_and_rolls_back_on_failure() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Stories.ePuB");
    let dbfile = dir.path().join("initial.db");
    write(&path, OPF, CHAPTER, &[("Books/toc.ncx", NCX)]);
    let catalog = common::store(&dbfile);
    let db = Connection::open(&dbfile).unwrap();
    let save = |id: &str| {
        catalog.import_epub(
            &dbfile,
            OWNER,
            EpubImport::from_file(&path, id.to_owned()).unwrap(),
            NOW,
        )
    };
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let totals = || ["documents", "document_imports", "content_segments"].map(count);
    let before = totals();
    db.execute_batch("CREATE TRIGGER fail_epub BEFORE INSERT ON content_segments BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(save(REQUEST).is_err());
    assert_eq!(totals(), before);
    db.execute_batch("DROP TRIGGER fail_epub").unwrap();
    let receipt = save(REQUEST).unwrap();
    assert_eq!(receipt["title"], "Short Stories");
    assert_eq!(receipt["language"], "ja");
    assert_eq!(receipt["lessons"], 2);
    assert_eq!(receipt["filename"], "Stories.ePuB");
    assert!(!receipt.to_string().contains(dir.path().to_str().unwrap()));
    let after = totals();
    assert_eq!(save(NEXT).unwrap()["taskId"], receipt["taskId"]);
    assert_eq!(totals(), after);
    let id = receipt["documentId"].as_str().unwrap();
    assert!(id.starts_with("doc_epub_"));
    let books = || {
        catalog
            .textbook_read(&dbfile, OWNER, Request::Books, NOW)
            .unwrap()
    };
    let book = books()
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == id)
        .unwrap()
        .clone();
    assert_eq!(book["textImport"]["kind"], "epub");
    assert_eq!(book["textImport"]["taskId"], receipt["taskId"]);
    let lessons = &book["ast"]["lessons"];
    assert_eq!(lessons[0]["title"], "第一章");
    assert_eq!(lessons[1]["title"], "第二章");
    assert_eq!(lessons[0]["dialogues"][0]["japanese"], "Hello & welcome!");
    assert_eq!(lessons[0]["dialogues"][1]["japanese"], "Nice day.");
    let chapter = catalog
        .textbook_read(
            &dbfile,
            OWNER,
            Request::Chapter {
                document_id: id.to_owned(),
                node_id: lessons[1]["id"].as_str().unwrap().into(),
            },
            NOW,
        )
        .unwrap();
    assert_eq!(chapter["document"]["ast"], book["ast"]);
    let raw: String = db
        .query_row(
            "SELECT d.content FROM documents d JOIN document_imports i ON i.document_id=d.id
        WHERE d.id=? AND i.source_kind='epub' AND i.status='done'
        AND d.source_publisher='EPUB导入（自有资料）'",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        raw,
        "# Short Stories\n\n# 第一章\n\nA: Hello & welcome!\nB: Nice day.\n\n# 第二章\n\nさようなら。"
    );
    assert_eq!(count("document_imports"), before[1] + 1);
    write(
        &path,
        &OPF.replace("application/x-dtbncx+xml", "unused")
            .replace("two.xhtml", "%74wo.xhtml"),
        CHAPTER,
        &[],
    );
    assert!(save(REQUEST).is_err());
    assert_eq!(totals(), after);
    let nav = save(NEXT).unwrap();
    assert_ne!(nav["documentId"], id);
    let ast: Value = books()
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == nav["documentId"])
        .unwrap()["ast"]
        .clone();
    assert_eq!(ast["lessons"][0]["title"], "An outing");
    assert_eq!(ast["lessons"][1]["title"], "Home");
    let final_count = totals();
    let toc_only = OPF.replace("application/x-dtbncx+xml", "unused");
    write(
        &path,
        &toc_only,
        &format!("<html>{}</html>", "<p>Another sentence.</p>".repeat(301)),
        &[],
    );
    assert!(
        save("838f01db-c6e9-46f5-8a52-c52e43c8b8e1")
            .unwrap_err()
            .to_string()
            .contains("300")
    );
    assert_eq!(totals(), final_count);
    write(
        &path,
        &toc_only,
        "<html><body><h1>Reading</h1><h2>Unit 1</h2><p>Chapter one.</p><h2>Unit 2</h2><p>Chapter two.</p></body></html>",
        &[],
    );
    let units = save("838f01db-c6e9-46f5-8a52-c52e43c8b8e1").unwrap();
    let list = books();
    let result = list
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == units["documentId"])
        .unwrap();
    let units = &result["ast"]["lessons"];
    assert_eq!(units[0]["title"], "Unit 1");
    assert_eq!(units[0]["lessonNumber"], 1);
    assert_eq!(units[1]["title"], "Unit 2");
    assert_eq!(units[2]["title"], "Home");
    assert_eq!(units[2]["lessonNumber"], 3);
}
