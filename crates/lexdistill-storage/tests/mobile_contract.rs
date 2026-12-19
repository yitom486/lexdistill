//! Round-trip the actual phone schemas without a WebView or a running gateway.
use lexdistill_storage::mobile;
use serde_json::{Value, json};
use std::process::Command;

fn web(args: Value) -> Value {
    let out = Command::new("bun")
        .arg("tests/mobile_contract.ts")
        .arg(args.to_string())
        .output()
        .expect("run Bun contract fixture");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
#[ignore = "requires the frozen Bun workspace"]
fn native_and_web_exchange_starters_previews_ratings_and_receipts() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("review.sqlite");
    let mut db = mobile::open(&path).unwrap();
    let starters: Vec<mobile::Card> = serde_json::from_value(web(Value::Null)).unwrap();
    let deck = mobile::open_deck(&mut db, &starters).unwrap();
    let first = &deck.cards[0];
    let preview = mobile::preview(&db, &first.card.id, 0, 1000).unwrap();
    let review = serde_json::from_value(web(json!({"deck":deck,"preview":preview}))).unwrap();
    let saved = mobile::record(&mut db, &review).unwrap();
    drop(db);
    let db = mobile::open(&path).unwrap();
    let restored = mobile::read(&db).unwrap();
    assert_eq!(web(json!({"deck":restored,"saved":saved})), true);
}
