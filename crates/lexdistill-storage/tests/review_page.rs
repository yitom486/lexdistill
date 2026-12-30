mod common;

use common::{NOW, OWNER, store};
use lexdistill_storage::desktop::{
    Error,
    cards::{Language, PageRequest, count_due, page},
    catalog::PrepareError,
    progress::StudyRequest,
};
use rusqlite::Connection;
use std::{path::Path, time::Instant};

fn deck(path: &Path, size: u32) -> Connection {
    let catalog = store(path);
    catalog.prepare(path, OWNER, Language::En, NOW).unwrap();
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TEMP TABLE sample AS SELECT * FROM flashcards WHERE language='en' LIMIT 1;
        DELETE FROM flashcards;",
    )
    .unwrap();
    db.execute("WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<?1)
        INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
        SELECT printf('item-%06d',n),user_id,language,type,front,back,tags,
          json_set(fsrs,'$.dueAt',strftime('%Y-%m-%dT%H:%M:%fZ',?2/1000,'unixepoch',printf('%+d seconds',n%3-1))),
          examples_json FROM ids CROSS JOIN sample", (size,NOW)).unwrap();
    db
}

fn next() -> PageRequest {
    PageRequest {
        language: Language::En,
        due_only: true,
        limit: 1,
        offset: 0,
    }
}

#[test]
fn review_page_preserves_id_order_due_boundary_and_invalid_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("queue.db");
    let db = deck(&path, 6);
    let read = |request| page(&path, OWNER, request, NOW).unwrap();
    assert_eq!(count_due(&path, OWNER, Language::En, NOW).unwrap(), 4);
    assert_eq!(count_due(&path, "other", Language::En, NOW).unwrap(), 0);
    let other = read(PageRequest {
        language: Language::Ko,
        ..next()
    });
    assert_eq!(
        (other.total, other.due_count, other.next_due_at_ms),
        (0, 0, None)
    );
    assert!(other.cards.is_empty());
    let past = read(PageRequest {
        offset: 4,
        ..next()
    });
    assert!(past.cards.is_empty());
    assert_eq!(
        (past.total, past.due_count, past.next_due_at_ms),
        (6, 4, Some(NOW + 1000))
    );
    let first = read(next());
    assert_eq!(
        (first.total, first.due_count, first.next_due_at_ms),
        (6, 4, Some(NOW + 1000))
    );
    assert_eq!(first.cards[0].id, "item-000001");
    let second = read(PageRequest {
        offset: 1,
        ..next()
    });
    assert_eq!(second.cards[0].id, "item-000003");
    let all = read(PageRequest {
        due_only: false,
        limit: 6,
        ..next()
    });
    assert_eq!(
        all.cards.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        [
            "item-000001",
            "item-000003",
            "item-000004",
            "item-000006",
            "item-000002",
            "item-000005"
        ]
    );
    let early = page(&path, OWNER, next(), NOW - 2000).unwrap();
    assert!(early.cards.is_empty());
    assert_eq!(early.next_due_at_ms, Some(NOW - 1000));
    db.execute(
        "UPDATE flashcards SET fsrs=json_set(fsrs,'$.dueAt','invalid') WHERE id='item-000006'",
        [],
    )
    .unwrap();
    assert!(matches!(
        count_due(&path, OWNER, Language::En, NOW),
        Err(Error::Invalid)
    ));
    assert!(matches!(
        page(&path, OWNER, next(), NOW),
        Err(Error::Invalid)
    ));
}

#[test]
fn first_due_matches_a_full_page_across_scopes_and_dates() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.db");
    let db = deck(&path, 12);
    db.execute_batch(
        "UPDATE flashcards SET id='000-foreign',user_id='other' WHERE id='item-000001';
         UPDATE flashcards SET id='000-ja',language='ja' WHERE id='item-000003';
         UPDATE flashcards SET id='a-last-inserted' WHERE id='item-000012';",
    )
    .unwrap();
    for language in [Language::En, Language::Ja, Language::Ko] {
        for time in [NOW - 1001, NOW - 1000, NOW, NOW + 999, NOW + 1000] {
            let request = PageRequest { language, ..next() };
            let first = page(&path, OWNER, request, time).unwrap();
            let mut all = page(
                &path,
                OWNER,
                PageRequest {
                    limit: 50,
                    ..request
                },
                time,
            )
            .unwrap();
            all.cards.truncate(1);
            assert_eq!(
                serde_json::to_value(first).unwrap(),
                serde_json::to_value(all).unwrap()
            );
        }
    }
}

#[test]
fn indexed_pages_match_the_same_deck_without_an_index() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pages.db");
    let db = deck(&path, 60);
    db.execute_batch(
        "UPDATE flashcards SET user_id='other' WHERE id='item-000002';
         UPDATE flashcards SET language='ja' WHERE id='item-000001';
         UPDATE flashcards SET fsrs=json_set(fsrs,'$.dueAt','2026-12-26T17:00:00.001+01:00')
         WHERE id='item-000003';",
    )
    .unwrap();
    let read = || {
        let mut pages = Vec::new();
        for time in [NOW - 2000, NOW, NOW + 1, NOW + 2000] {
            for (due_only, limit, offset) in [
                (true, 1, 0),
                (true, 7, 2),
                (true, 7, 60),
                (false, 7, 37),
                (false, 500, 0),
                (false, 7, 60),
            ] {
                let req = PageRequest {
                    due_only,
                    limit,
                    offset,
                    ..next()
                };
                pages.push(serde_json::to_value(page(&path, OWNER, req, time).unwrap()).unwrap());
            }
        }
        pages
    };
    let indexed = read();
    db.execute_batch("DROP INDEX idx_flashcards_review_due_v1")
        .unwrap();
    assert_eq!(read(), indexed);
}

#[test]
#[ignore = "manual timing on a synthetic deck"]
fn review_page_latency() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("queue.db");
    drop(deck(&path, 20000));
    for (name, request, time) in [
        ("next", next(), NOW),
        ("empty", next(), NOW - 2000),
        (
            "list",
            PageRequest {
                due_only: false,
                limit: 500,
                ..next()
            },
            NOW,
        ),
    ] {
        let run = || page(&path, OWNER, request, time).unwrap();
        assert_eq!(run().total, 20000);
        let mut times = Vec::new();
        for _ in 0..21 {
            let start = Instant::now();
            std::hint::black_box(run());
            times.push(start.elapsed());
        }
        times.sort();
        println!("{name} median={:?} p95={:?}", times[10], times[19]);
    }
}

#[test]
fn invalid_page_does_not_create_or_reseed_a_store() {
    let dir = tempfile::tempdir().unwrap();
    let catalog = store(&dir.path().join("catalog.db"));
    let fresh = dir.path().join("fresh.db");
    for limit in [0, 501] {
        let result = catalog.review_page(&fresh, OWNER, PageRequest { limit, ..next() }, NOW);
        assert!(matches!(result, Err(PrepareError::Storage(Error::Invalid))));
        assert!(!fresh.exists());
    }
    let existing = dir.path().join("existing.db");
    catalog.ensure_store(&existing, OWNER, NOW).unwrap();
    let db = Connection::open(&existing).unwrap();
    db.execute("DELETE FROM flashcards", []).unwrap();
    assert!(
        catalog
            .review_page(&existing, OWNER, PageRequest { limit: 0, ..next() }, NOW)
            .is_err()
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM flashcards", [], |row| row
            .get::<_, u32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn analysis_allows_legacy_missing_dates_but_rejects_invalid_schedules() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.db");
    let db = deck(&path, 6);
    let catalog = store(&path);
    let report = || {
        catalog.study_request(
            &path,
            OWNER,
            StudyRequest::StudyAnalysis {
                user_id: OWNER.into(),
                language: Some(Language::En),
            },
            NOW,
        )
    };
    assert_eq!(report().unwrap()["dueCardsCount"], 4);
    for update in [
        "json_remove(fsrs,'$.dueAt')",
        "json_set(fsrs,'$.dueAt',null)",
        "json_set(fsrs,'$.dueAt','')",
    ] {
        db.execute(
            &format!("UPDATE flashcards SET fsrs={update} WHERE id='item-000002'"),
            [],
        )
        .unwrap();
        assert_eq!(report().unwrap()["dueCardsCount"], 5);
        assert!(matches!(
            count_due(&path, OWNER, Language::En, NOW),
            Err(Error::Invalid)
        ));
    }
    db.execute(
        "UPDATE flashcards SET fsrs=json_set(fsrs,'$.dueAt','not-a-date') WHERE id='item-000002'",
        [],
    )
    .unwrap();
    assert!(matches!(
        report(),
        Err(PrepareError::Storage(Error::Invalid))
    ));
    db.execute(
        "UPDATE flashcards SET user_id='other' WHERE id='item-000002'",
        [],
    )
    .unwrap();
    assert_eq!(report().unwrap()["dueCardsCount"], 4);
    db.execute(
        "UPDATE flashcards SET fsrs='broken' WHERE id='item-000006'",
        [],
    )
    .unwrap();
    assert!(report().is_err());
}
