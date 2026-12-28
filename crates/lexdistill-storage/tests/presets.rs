use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

#[test]
#[ignore = "verify offline preset planning against the Gateway and its repository"]
fn preset_planning_matches_gateway_without_writes() {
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
            .arg("tests/presets_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(reference).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    let suggest = |lang| catalog.generation_suggestion(&path, "student_web_01", lang);
    for (index, lang) in [
        None,
        Some(Language::En),
        Some(Language::Ja),
        Some(Language::Ko),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(suggest(lang).unwrap(), expected["suggestions"][index]);
    }
    assert_eq!(
        catalog
            .generation_suggestion(&path, "no-profile", None)
            .unwrap(),
        expected["empty"]
    );
    assert!(catalog.generation_suggestion(&path, "", None).is_err());
    for case in expected["cases"].as_array().unwrap() {
        assert_eq!(
            catalog.generation_budget(&case["adjustment"]).unwrap(),
            case["preview"]
        );
        assert_eq!(
            catalog.resolve_generation_preset(&case["input"]).unwrap(),
            case["resolved"]
        );
    }
    let base = &expected["cases"][9];
    for patch in [
        json!({"presetId":"unknown"}),
        json!({"presetVersion":"retired"}),
        json!({"categoryCounts":{"UNKNOWN":2}}),
        json!({"categoryCounts":{"VOCABULARY":-1}}),
        json!({"categoryCounts":{"GRAMMAR":1.5}}),
        json!({"categoryCounts":{"CLOZE":100}}),
        json!({"categoryCounts":{"LISTENING":21},"listeningModes":{"NEWS":19}}),
        json!({"listeningModes":{"PASSAGE":2}}),
        json!({"listeningModes":{"BAD":0}}),
        json!({"categoryCounts":{"LISTENING":0},"listeningModes":{"NEWS":1}}),
        json!({"presetId":"vocab-grammar","categoryCounts":{"WRITING":1}}),
        json!({"presetId":"vocab-grammar","categoryCounts":{"VOCABULARY":0,"GRAMMAR":0}}),
        json!({"maxQuestions":500}),
        json!({"userId":"someone"}),
    ] {
        let patch_input = |key: &str| {
            let mut request = base[key].clone();
            request
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            request
        };
        assert!(
            catalog
                .generation_budget(&patch_input("adjustment"))
                .is_err(),
            "{patch}"
        );
        assert!(
            catalog
                .resolve_generation_preset(&patch_input("input"))
                .is_err(),
            "{patch}"
        );
    }
    for (key, value) in [
        ("targetLevel", json!("N3")),
        ("language", json!("fr")),
        ("audio", Value::Null),
        ("modelId", json!("   ")),
        ("runtimeId", json!("injected")),
    ] {
        let mut request = base["input"].clone();
        request[key] = value;
        assert!(
            catalog.resolve_generation_preset(&request).is_err(),
            "{key}"
        );
    }
    let mut request = base["input"].clone();
    request["audio"]["speed"] = json!(2.1);
    assert!(catalog.resolve_generation_preset(&request).is_err());
    request.as_object_mut().unwrap().remove("audio");
    assert!(catalog.resolve_generation_preset(&request).is_err());
    assert_eq!(version(), before);
    db.execute("UPDATE mistakes SET last_grading='bad' WHERE id='m8'", [])
        .unwrap();
    assert_eq!(suggest(None).unwrap(), expected["suggestions"][0]);
    db.execute("UPDATE mistakes SET is_resolved=0 WHERE id='m8'", [])
        .unwrap();
    assert!(suggest(None).is_err());
    db.execute("UPDATE mistakes SET question='bad' WHERE id='m1'", [])
        .unwrap();
    assert!(suggest(Some(Language::En)).is_err());
    assert_eq!(
        suggest(Some(Language::Ko)).unwrap(),
        expected["suggestions"][3]
    );
    db.execute("DELETE FROM mistakes WHERE language='ko'", [])
        .unwrap();
    assert_eq!(
        suggest(Some(Language::Ko)).unwrap()["presetId"],
        "comprehensive"
    );
}
