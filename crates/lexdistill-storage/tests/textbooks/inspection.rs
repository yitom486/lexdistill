use super::*;

#[test]
#[ignore = "compares PDF preflight with the Gateway inspector and its actual asset repository"]
fn inspect_pdf() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/textbooks_reference.ts")
            .arg(&path)
            .arg(&reference)
            .arg("--inspect")
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    let samples = expected["inspection"].as_object().unwrap();
    let inspect = |hash: &str| catalog.inspect_textbook(&path, "student_web_01", hash);
    let before = fs::read(&path).unwrap();
    for (id, sample) in samples {
        assert_eq!(
            inspect(sample["fingerprint"].as_str().unwrap()).unwrap(),
            sample["report"],
            "{id}"
        );
    }
    assert_eq!(samples["book"]["report"]["matchedDocument"]["lineCount"], 2);
    assert_eq!(samples["outline"]["report"]["canDirectlyUse"], false);
    assert_eq!(samples["ready"]["report"]["status"], "ready");
    assert_eq!(
        samples["ready"]["report"]["matchedDocument"]["lineCount"],
        0
    );
    assert_eq!(
        samples["legacy"]["report"]["matchedDocument"]["lessonCount"],
        0
    );
    assert!(inspect("bad input").is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let db = Connection::open(&path).unwrap();
    let hash = samples["book"]["fingerprint"].as_str().unwrap();
    db.execute("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].id','second') WHERE id='book'",[]).unwrap();
    assert!(inspect(hash).is_err());
    db.execute("UPDATE documents SET chapters_json='{' WHERE id='book'", [])
        .unwrap();
    assert!(inspect(hash).is_err());
    assert_eq!(
        inspect(samples["shared"]["fingerprint"].as_str().unwrap()).unwrap(),
        samples["shared"]["report"]
    );
}
