use super::*;

fn card() -> Card {
    Card {
        id: "vocab-1".into(),
        front: "猫".into(),
        back: "猫咪".into(),
        ..Default::default()
    }
}

fn review() -> Review {
    Review {
        card_id: card().id,
        revision: 1,
        rating: Rating::Good,
        at: 1000,
    }
}

#[test]
fn cold_start_and_replay() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("学习库.sqlite");
    let mut db = open(&path).unwrap();
    open_deck(&mut db, &[card()]).unwrap();
    record(&mut db, &review()).unwrap();
    drop(db);
    let mut db = open(&path).unwrap();
    record(&mut db, &review()).unwrap();
    let deck = read(&db).unwrap();
    assert_eq!(deck.cards.len(), 1);
    assert_eq!(deck.cards[0].card.front, "猫");
    assert_eq!(deck.cards[0].revision, 1);
    assert_eq!(deck.cards[0].due_at_ms, Some(601000));
}

#[test]
fn invalid_input_rolls_back_and_stale_events_are_rejected() {
    let mut db = open(Path::new(":memory:")).unwrap();
    let bad = Card {
        id: "bad".into(),
        front: " ".into(),
        ..card()
    };
    assert!(open_deck(&mut db, &[card(), bad]).is_err());
    assert!(read(&db).unwrap().cards.is_empty());
    assert!(record(&mut db, &review()).is_err());
    open_deck(&mut db, &[card()]).unwrap();
    record(&mut db, &review()).unwrap();
    assert!(
        record(
            &mut db,
            &Review {
                rating: Rating::Again,
                ..review()
            }
        )
        .is_err()
    );
    assert!(
        record(
            &mut db,
            &Review {
                revision: 3,
                ..review()
            }
        )
        .is_err()
    );
    assert!(
        record(
            &mut db,
            &Review {
                revision: 2,
                at: 999,
                ..review()
            }
        )
        .is_err()
    );
    assert_eq!(read(&db).unwrap().cards[0].revision, 1);
}

#[test]
fn ipc_payloads_roundtrip_without_changing_ids_or_grades() {
    let mut db = open(Path::new(":memory:")).unwrap();
    let card: Card =
        serde_json::from_str(r#"{"id":"local","front":"coffee","back":"咖啡"}"#).unwrap();
    open_deck(&mut db, &[card]).unwrap();
    let payload =
        serde_json::json!({"cardId":"local", "rating":"GOOD", "revision":1, "at":1650000000000i64});
    let review: Review = serde_json::from_value(payload.clone()).unwrap();
    record(&mut db, &review).unwrap();
    let restored = serde_json::to_value(read(&db).unwrap()).unwrap();
    assert!(restored.get("reviews").is_none());
    let json: String = db
        .query_row("SELECT payload FROM reviews", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&json).unwrap(),
        payload
    );
    assert_eq!(restored["cards"][0]["dueAtMs"], 1650000600000i64);
    assert_eq!(restored["cards"][0]["id"], "local");
    let mut invalid = payload;
    invalid["rating"] = serde_json::json!("UNKNOWN");
    assert!(serde_json::from_value::<Review>(invalid).is_err());
}

#[test]
fn rejects_early_rating_even_when_revision_and_time_increase() {
    let mut db = open(Path::new(":memory:")).unwrap();
    open_deck(&mut db, &[card()]).unwrap();
    record(&mut db, &review()).unwrap();
    let early = Review {
        at: 600999,
        revision: 2,
        ..review()
    };
    assert!(record(&mut db, &early).is_err());
    record(
        &mut db,
        &Review {
            at: 601000,
            ..early
        },
    )
    .unwrap();
}

#[test]
fn preview_matches_commit_and_a_delayed_retry_does_not_rewind() {
    let mut db = open(Path::new(":memory:")).unwrap();
    let new = add(&mut db, &card()).unwrap();
    assert_eq!(new.revision, 0);
    let choices = preview(&db, &new.card.id, 0, 1000).unwrap();
    assert_eq!(choices.len(), 4);
    assert_eq!(serde_json::to_value(&choices).unwrap()["GOOD"], 600000);
    assert_eq!(
        record(&mut db, &review()).unwrap().due_at_ms,
        Some(1000 + choices[&Rating::Good])
    );
    assert!(preview(&db, &new.card.id, 0, 601000).is_err());
    assert!(preview(&db, &new.card.id, 1, 600999).is_err());
    let second = Review {
        revision: 2,
        at: 601000,
        ..review()
    };
    let due = record(&mut db, &second).unwrap().due_at_ms;
    let replayed = record(&mut db, &review()).unwrap();
    assert_eq!(replayed.revision, 2);
    assert_eq!(replayed.due_at_ms, due);
    assert_eq!(read(&db).unwrap().cards[0].due_at_ms, due);
}

#[test]
fn never_reseed_over_orphaned_history() {
    let mut db = open(Path::new(":memory:")).unwrap();
    add(&mut db, &card()).unwrap();
    record(&mut db, &review()).unwrap();
    db.execute_batch("PRAGMA foreign_keys=OFF; DELETE FROM cards; PRAGMA foreign_keys=ON;")
        .unwrap();
    assert!(open_deck(&mut db, &[card()]).is_err());
    assert!(
        !db.prepare("SELECT 1 FROM cards")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

#[test]
fn conflicting_log_metadata_blocks_reads_and_further_grades() {
    let mut db = open(Path::new(":memory:")).unwrap();
    add(&mut db, &card()).unwrap();
    record(&mut db, &review()).unwrap();
    db.execute("UPDATE reviews SET at=at+1", []).unwrap();
    assert!(read(&db).is_err());
    assert!(
        record(
            &mut db,
            &Review {
                at: 601000,
                revision: 2,
                ..review()
            }
        )
        .is_err()
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM reviews", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}
