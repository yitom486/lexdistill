use super::*;
use lexdistill_storage::desktop::evidence::AssessmentRead::*;

#[test]
#[ignore = "verify versioned archives and previews against Gateway"]
fn archived_versions_and_previews() {
    let (_dir, path, c, expected) = fixture("materials");
    let e = &expected["materials"];
    let read = |lang, request| c.assessment_read(&path, USER, lang, request, 0);
    for (lang, name) in [(Language::En, "en"), (Language::Ko, "ko")] {
        let catalog = read(lang, Materials).unwrap();
        assert_eq!(catalog, e[name]["catalog"]);
        for detail in e[name]["details"].as_array().unwrap() {
            let request = || Material {
                id: detail["id"].as_str().unwrap().into(),
            };
            assert_eq!(&read(lang, request()).unwrap(), detail);
            assert!(read(Language::Ja, request()).is_err());
            assert!(
                c.assessment_read(&path, "other", lang, request(), 0)
                    .is_err()
            );
        }
    }
    assert_eq!(read(Language::Ja, Materials).unwrap()["items"], json!([]));
    let preview = |material| read(Language::En, Preview { material });
    for case in e["previews"].as_array().unwrap() {
        assert_eq!(preview(case["input"].clone()).unwrap(), case["result"]);
    }
    let mut input = e["previews"][1]["input"].clone();
    input["additional"] = json!([input["text"].as_str().unwrap().to_uppercase()]);
    assert!(preview(input).is_err());
    for passage in e["blocked"].as_array().unwrap() {
        let mut input = e["previews"][1]["input"].clone();
        input["text"] = passage.clone();
        assert!(preview(input).is_err());
    }
    for url in [
        "http://example.org",
        "https://example.org/?hidden=1",
        "https://user@example.org/",
    ] {
        let mut input = e["previews"][1]["input"].clone();
        input["url"] = json!(url);
        assert!(preview(input).is_err());
    }
    let mut input = e["previews"][1]["input"].clone();
    input["additional"] = json!(["あ".repeat(7999)]);
    assert!(preview(input).is_err());
    let db = Connection::open(&path).unwrap();
    let id = e["en"]["details"][0]["id"].as_str().unwrap();
    for field in ["body", "source_key", "material_key"] {
        // The read-only command opens its own connection, so the damage must be committed.
        let original: String = db
            .query_row(
                &format!("SELECT {field} FROM reading_materials WHERE id=?1"),
                [id],
                |r| r.get(0),
            )
            .unwrap();
        db.execute(
            &format!("UPDATE reading_materials SET {field}=?1 WHERE id=?2"),
            ["x".repeat(64).as_str(), id],
        )
        .unwrap();
        assert!(read(Language::En, Material { id: id.into() }).is_err());
        db.execute(
            &format!("UPDATE reading_materials SET {field}=?1 WHERE id=?2"),
            [original.as_str(), id],
        )
        .unwrap();
        assert_eq!(
            read(Language::En, Material { id: id.into() }).unwrap(),
            e["en"]["details"][0]
        );
    }
}

#[test]
#[ignore = "coverage must preserve Gateway order, material assignment and open token"]
fn syllabus_coverage() {
    let (dir, path, c, expected) = fixture("materials");
    let plans = &expected["materials"]["plans"];
    let read = |syllabus| c.assessment_read(&path, USER, Language::En, Coverage { syllabus }, 0);
    for case in plans.as_array().unwrap() {
        let mut input = case["input"].clone();
        input.as_object_mut().unwrap().sort_keys();
        for row in input["rows"].as_array_mut().unwrap() {
            row.as_object_mut().unwrap().sort_keys();
        }
        assert_eq!(read(input).unwrap(), case["result"]);
    }
    let first = plans[0]["input"].clone();
    let mut bad = first.clone();
    bad["rows"][1] = bad["rows"][0].clone();
    assert!(read(bad).is_err());
    let mut bad = first.clone();
    bad["rows"][0]["count"] = json!(50);
    assert!(read(bad).is_err());
    assert!(
        c.assessment_read(
            &path,
            USER,
            Language::Ko,
            Coverage {
                syllabus: first.clone()
            },
            0
        )
        .is_err()
    );
    let receipt = dir.path().join("open.json");
    let result = read(first.clone()).unwrap();
    assert_eq!(result["missing"], 0);
    fs::write(
        &receipt,
        json!({"mode":"exam","requestId":"rust","syllabus":first,"coverageToken":result["token"]})
            .to_string(),
    )
    .unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(receipt)
            .arg("redeem")
            .status()
            .unwrap()
            .success()
    );
    let after = read(first).unwrap();
    assert_eq!(after["missing"], 2);
    assert_ne!(after["token"], result["token"]);
}
