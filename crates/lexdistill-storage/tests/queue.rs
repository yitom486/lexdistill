use lexdistill_core::fsrs::Rating;
use lexdistill_storage::desktop::{
    self,
    cards::{Language, PageRequest},
};
use rusqlite::Connection;
use std::process::Command;

#[test]
#[ignore = "requires Bun to export the canonical schema and seed manifest"]
fn offline_first_run_reopens_in_gateway_and_preserves_scheduling() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("学习.db");
    let manifest = dir.path().join("manifest.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = desktop::catalog::Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let user = "student_web_01";
    let now = 1767225600000;
    assert!(desktop::cards::count_due(&db, user, Language::En, now).is_err());
    assert!(!db.exists());
    catalog.prepare(&db, user, Language::En, now).unwrap();
    let request = PageRequest {
        language: Language::En,
        limit: 1,
        offset: 0,
        due_only: true,
    };
    let first = desktop::cards::page(&db, user, request, now).unwrap();
    assert_eq!((first.total, first.due_count, first.cards.len()), (2, 2, 1));
    let card = &first.cards[0];
    let original = serde_json::to_value(card).unwrap();
    assert_eq!(original["front"], "water");
    assert!(matches!(
        desktop::cards::get(&db, "different", &card.id),
        Err(desktop::Error::NotFound)
    ));
    let second = desktop::cards::page(
        &db,
        user,
        PageRequest {
            offset: 1,
            ..request
        },
        now,
    )
    .unwrap();
    assert_ne!(card.id, second.cards[0].id);
    assert!(
        desktop::cards::page(
            &db,
            user,
            PageRequest {
                limit: 501,
                ..request
            },
            now
        )
        .is_err()
    );
    desktop::commit(
        &db,
        &desktop::Review {
            user_id: user.into(),
            card_id: card.id.clone(),
            expected_due_at: original["fsrs"]["dueAt"].as_str().unwrap().into(),
            expected_reps: 0,
            rating: Rating::Good,
        },
        now,
    )
    .unwrap();
    catalog.prepare(&db, user, Language::En, now).unwrap();
    let after = desktop::cards::page(
        &db,
        user,
        PageRequest {
            due_only: false,
            ..request
        },
        now,
    )
    .unwrap();
    assert_eq!(
        (after.total, after.due_count, after.next_due_at_ms),
        (2, 1, Some(now + 600000))
    );
    assert_eq!(after.cards[0].id, second.cards[0].id);
    assert_eq!(
        desktop::cards::count_due(&db, user, Language::En, now + 600000).unwrap(),
        2
    );
    assert_eq!(
        desktop::cards::count_due(&db, user, Language::Ko, now).unwrap(),
        0
    );
    let mut pages = serde_json::json!({});
    for (language, key) in [(Language::En, "en"), (Language::Ja, "ja")] {
        let page = desktop::cards::page(
            &db,
            user,
            PageRequest {
                language,
                due_only: false,
                limit: 500,
                ..request
            },
            now + 600000,
        )
        .unwrap();
        pages[key] = serde_json::to_value(page.cards).unwrap();
    }
    let serialized = dir.path().join("pages.json");
    std::fs::write(&serialized, serde_json::to_vec(&pages).unwrap()).unwrap();
    let result = Command::new("bun")
        .arg("tests/reopen_desktop.ts")
        .arg(&db)
        .arg(serialized)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<510)
        INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs)
        SELECT printf('a%03d',i),'student_web_01','en','VOCABULARY','front','back','[]',fsrs
        FROM n,flashcards WHERE id='card_en_01'",
    )
    .unwrap();
    let large = desktop::cards::page(
        &db,
        user,
        PageRequest {
            limit: 500,
            due_only: false,
            ..request
        },
        now,
    )
    .unwrap();
    assert_eq!(
        (large.total, large.due_count, large.cards.len()),
        (512, 1, 500)
    );
    assert_eq!(large.cards[0].id, "card_en_02");
    let tail = desktop::cards::page(
        &db,
        user,
        PageRequest {
            offset: 500,
            limit: 500,
            due_only: false,
            ..request
        },
        now,
    )
    .unwrap();
    assert_eq!(tail.cards.len(), 12);
    assert!(
        large
            .cards
            .iter()
            .all(|a| tail.cards.iter().all(|b| a.id != b.id))
    );
    let later = desktop::cards::page(
        &db,
        user,
        PageRequest {
            offset: 1,
            ..request
        },
        now,
    )
    .unwrap();
    assert!(later.cards.is_empty());
    let untouched = dir.path().join("broken.db");
    std::fs::write(&untouched, b"not a learning database").unwrap();
    assert!(
        catalog
            .prepare(&untouched, user, Language::En, now)
            .is_err()
    );
    assert_eq!(
        std::fs::read(&untouched).unwrap(),
        b"not a learning database"
    );

    conn.execute(
        "UPDATE schema_migrations SET name='unknown' WHERE version=1",
        [],
    )
    .unwrap();
    assert!(
        catalog
            .prepare(&db, "default_user", Language::En, now)
            .is_err()
    );
    assert_eq!(
        desktop::cards::count_due(&db, "default_user", Language::En, now).unwrap(),
        0
    );
}

#[test]
fn incomplete_bootstrap_never_publishes_a_database_or_reuses_an_orphan_journal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fresh.db");
    let catalog = desktop::catalog::Catalog::decode(br#"{
        "migrations":[{"version":1,"name":"test","statements":["CREATE TABLE partial(id INTEGER)","INVALID SQL"]}],
        "morphology":{"english":[],"japanese":[],"korean":[],"prefixes":[]},
        "wordlists":{"rules":{"levels":[],"ceilings":{},"ratio":0.8,"days":21,"units":[]},"sql":"","groups":[],"sources":[]},
        "evidence":{"proposal_rules":{},"reading_templates":{},"practice_rule_feedback":{},"generation_defaults":{},"preset_policy":{},"questions":[],"transfer":{},"presets":[],"topics":[],"minimum":3,"reading_skill":"test","priority":{},"checks":{},"check_provenance":null,"draft_rules":{"key":"","marked":""},"max_archive_bytes":0,"max_question_rows":500,"max_excerpt_chars":0,"modelRequestLimitMs":150000,"shared":[],"schemas":{}},
        "gates":{}, "assembly":{"readings":[],"templates":[],"skills":{},"formats":{}},
        "planning":{"hints":{},"units":[],"exams":{},"bank":{}},
        "curriculum":{"kana":[],"hangul":[],"lessons":[]},
        "pitch":[], "dictionaries":[], "starters":{"en":[],"ja":[]}
    }"#).unwrap();
    assert!(matches!(
        catalog.prepare(&path, "student_web_01", Language::En, 0),
        Err(desktop::catalog::PrepareError::Sql(_))
    ));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    for suffix in ["-wal", "-shm", "-journal"] {
        let side = dir.path().join(format!("fresh.db{suffix}"));
        std::fs::write(&side, b"recovery data").unwrap();
        assert!(matches!(
            catalog.prepare(&path, "student_web_01", Language::En, 0),
            Err(desktop::catalog::PrepareError::Version)
        ));
        assert!(!path.exists());
        assert_eq!(std::fs::read(&side).unwrap(), b"recovery data");
        std::fs::remove_file(side).unwrap();
    }
}
