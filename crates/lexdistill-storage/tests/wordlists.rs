use lexdistill_storage::desktop::{
    cards::Language,
    catalog::{Catalog, PrepareError},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

#[test]
#[ignore = "compares fresh and existing desktop wordlists with Gateway"]
fn wordlists_match_gateway_and_follow_card_state() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.db");
    let other = dir.path().join("gateway.db");
    let manifest = dir.path().join("catalog.json");
    let output = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/wordlists_reference.ts")
            .arg(&other)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let user = "student_web_01";
    let now = 1_800_000_000_000;
    assert!(catalog.wordlists(&path, user, Language::En).is_err());
    assert!(!path.exists());
    catalog.ensure_store(&path, user, now).unwrap();
    for (lang, code) in [
        (Language::En, "en"),
        (Language::Ja, "ja"),
        (Language::Ko, "ko"),
    ] {
        for file in [&path, &other] {
            let result =
                serde_json::to_value(catalog.wordlists(file, user, lang).unwrap()).unwrap();
            assert_eq!(
                result,
                json!({"language":code,"userId":user,"groups":expected[code]})
            );
        }
    }
    let db = Connection::open(&path).unwrap();
    assert_eq!(db.query_row("SELECT count(*) FROM local_dictionary_entries e JOIN dictionary_sources s ON s.id=e.source_id AND s.language=e.language",[],|r| r.get::<_,u32>(0)).unwrap(),172);
    let first = |owner| {
        let result =
            serde_json::to_value(catalog.wordlists(&path, owner, Language::En).unwrap()).unwrap();
        result["groups"][0]["words"][0].clone()
    };
    let entry = "starter_en_water";
    let request =
        serde_json::from_value(json!({"language":"en","entryId":entry,"requestId":"rc19"}))
            .unwrap();
    let saved = serde_json::to_value(
        catalog
            .collect_dictionary_entry(&path, user, request, now)
            .unwrap(),
    )
    .unwrap();
    let id = saved["card"]["id"].as_str().unwrap();
    assert_eq!(first(user)["cardId"], id);
    assert_eq!(first(user)["collected"], true);
    assert_eq!(first(user)["studied"], false);
    catalog
        .mark_card_studied(&path, user, Language::En, id, now + 1)
        .unwrap();
    assert_eq!(first(user)["studied"], true);
    assert_eq!(first("other")["collected"], false);
    // A card collected through another dictionary still matches an exact word and reading.
    db.execute(
        "UPDATE flashcards SET source_entry_id=NULL WHERE id=?1",
        [id],
    )
    .unwrap();
    assert_eq!(first(user)["studied"], true);
    db.execute(
        "UPDATE global_vocabulary SET reading='different' WHERE id=?1",
        [saved["card"]["vocabularyId"].as_str().unwrap()],
    )
    .unwrap();
    assert_eq!(first(user)["collected"], false);
    db.execute(
        "UPDATE flashcards SET source_entry_id=?1 WHERE id=?2",
        [entry, id],
    )
    .unwrap();
    assert_eq!(first(user)["studied"], true);
    db.execute("UPDATE flashcards SET language='ja' WHERE id=?1", [id])
        .unwrap();
    assert_eq!(first(user)["collected"], false);
    db.execute(
        "DELETE FROM local_dictionary_entries WHERE language='en'",
        [],
    )
    .unwrap();
    assert!(first(user).is_null());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM local_dictionary_entries WHERE language='en'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        0
    );
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(
        catalog.wordlists(&path, user, Language::Ja),
        Err(PrepareError::Version)
    ));
}
