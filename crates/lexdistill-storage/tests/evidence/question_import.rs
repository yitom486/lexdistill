use super::*;
use lexdistill_storage::desktop::evidence::AssessmentRead::ImportPreview;

#[test]
#[ignore = "compare per-row decisions and redeem the local preview with the real gateway"]
fn question_import() {
    let (dir, path, c, cases) = fixture("question-import");
    let preview = |user: &str, lang, file: &Value| {
        c.assessment_read(&path, user, lang, ImportPreview { file: file.clone() }, 0)
    };
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, u32>(0))
            .unwrap()
    };
    let before = version();
    for (name, sample) in cases.as_object().unwrap() {
        let lang = serde_json::from_value(sample["language"].clone()).unwrap();
        let actual = preview(USER, lang, &sample["file"]).unwrap();
        assert_eq!(actual["lines"], sample["preview"]["lines"], "{name}");
        assert_eq!(actual, sample["preview"], "{name}");
    }
    let file = &cases["link"]["file"];
    assert_eq!(preview("other", Language::En, file).unwrap()["changes"], 2);
    assert_eq!(preview(USER, Language::Ja, file).unwrap()["invalid"], 2);
    for bad in [
        json!({"text":"[]"}),
        json!({"text":"{"}),
        json!({"text":"字".repeat(350000)}),
        json!({"url":"https://example.org/?key=x"}),
        json!({"label":"bad\u{0}id"}),
        json!({"format":"csv","text":"id,id\n1,2"}),
        json!({"format":"csv","text":"id,language,type,skillId,prompt,answer,explanation\n\"unclosed"}),
        json!({"text":json!(vec![Value::Null;501]).to_string()}),
    ] {
        let mut input = file.clone();
        input
            .as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        assert!(preview(USER, Language::En, &input).is_err());
    }
    let receipt = dir.path().join("commit.json");
    let redeem = |name: &str| {
        let f = &cases[name]["file"];
        json!({"file":f,"token":preview(USER,Language::En,f).unwrap()["token"]})
    };
    let mut payload = redeem("commit");
    payload["stale"] = redeem("stale");
    assert_eq!(before, version());
    fs::write(&receipt, payload.to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(&receipt)
            .arg("question-import-commit")
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(
        preview(USER, Language::En, &payload["file"]).unwrap()["changes"],
        0
    );
}
