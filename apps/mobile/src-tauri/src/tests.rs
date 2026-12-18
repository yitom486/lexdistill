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
    insert(&mut db, &[card()]).unwrap();
    record(&mut db, &review()).unwrap();
    drop(db);
    let mut db = open(&path).unwrap();
    record(&mut db, &review()).unwrap();
    let deck = read(&db).unwrap();
    assert_eq!(deck.cards.len(), 1);
    assert_eq!(deck.cards[0].front, "猫");
    assert_eq!(deck.reviews.len(), 1);
    assert_eq!(deck.reviews[0], review());
}

#[test]
fn invalid_input_rolls_back_and_stale_events_are_rejected() {
    let mut db = open(Path::new(":memory:")).unwrap();
    let bad = Card {
        id: "bad".into(),
        front: " ".into(),
        ..card()
    };
    assert!(insert(&mut db, &[card(), bad]).is_err());
    assert!(read(&db).unwrap().cards.is_empty());
    assert!(record(&mut db, &review()).is_err());
    insert(&mut db, &[card()]).unwrap();
    record(&mut db, &review()).unwrap();
    assert!(record(
        &mut db,
        &Review {
            rating: Rating::Again,
            ..review()
        }
    )
    .is_err());
    assert!(record(
        &mut db,
        &Review {
            revision: 3,
            ..review()
        }
    )
    .is_err());
    assert!(record(
        &mut db,
        &Review {
            revision: 2,
            at: 999,
            ..review()
        }
    )
    .is_err());
    assert_eq!(read(&db).unwrap().reviews.len(), 1);
}

#[test]
fn ipc_payloads_roundtrip_without_changing_ids_or_grades() {
    let mut db = open(Path::new(":memory:")).unwrap();
    let card: Card =
        serde_json::from_str(r#"{"id":"local","front":"coffee","back":"咖啡"}"#).unwrap();
    insert(&mut db, &[card]).unwrap();
    let payload =
        serde_json::json!({"cardId":"local", "rating":"GOOD", "revision":1, "at":1650000000000i64});
    let review: Review = serde_json::from_value(payload.clone()).unwrap();
    record(&mut db, &review).unwrap();
    let restored = serde_json::to_value(read(&db).unwrap()).unwrap();
    assert_eq!(restored["reviews"][0], payload);
    assert_eq!(restored["cards"][0]["id"], "local");
    let mut invalid = payload;
    invalid["rating"] = serde_json::json!("UNKNOWN");
    assert!(serde_json::from_value::<Review>(invalid).is_err());
}
