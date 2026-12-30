mod common;
use common::{NOW, OWNER, store};
use lexdistill_storage::desktop::{cards::Language, vocabulary::page::Request};
use rusqlite::{Connection, params};
use serde_json::json;

#[test]
fn vocabulary_page_matches_the_full_report_without_fetching_other_tracks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("vocabulary.db");
    let catalog = store(&path);
    let db = Connection::open(&path).unwrap();
    for (id, user, lang, word, reading) in [
        ("last", OWNER, "en", "water", ""),
        ("first", OWNER, "en", "lead", "a"),
        ("second", OWNER, "en", "lead", "b"),
        ("other-user", "other", "en", "admit", ""),
        ("other-lang", OWNER, "ja", "あめ", ""),
    ] {
        db.execute(
            "INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
             VALUES(?1,?2,?3,?4,?5,'sample','2026-12-30T00:00:00Z')",
            params![id, user, lang, word, reading],
        )
        .unwrap();
    }
    catalog
        .collect_vocabulary(
            &path,
            OWNER,
            serde_json::from_value(json!({
                "language":"en","vocabularyId":"second","scope":{}
            }))
            .unwrap(),
            NOW,
        )
        .unwrap();
    let full = json!(
        catalog
            .vocabulary(
                &path,
                OWNER,
                Language::En,
                serde_json::from_value(json!({})).unwrap()
            )
            .unwrap()
    );
    let all = full["entries"].as_array().unwrap();
    assert_eq!(all.len(), 3);
    let page = |index, limit, collected| {
        catalog.vocabulary_page(
            &path,
            OWNER,
            Language::En,
            Request {
                index,
                limit,
                collected,
            },
        )
    };
    for collected in [None, Some(false), Some(true)] {
        let expected: Vec<_> = all
            .iter()
            .filter(|v| collected.is_none() || v["collected"].as_bool() == collected)
            .collect();
        for (index, item) in expected.iter().enumerate() {
            let result = page(index, 1, collected).unwrap();
            assert_eq!(result.counts.total, 3);
            assert_eq!(result.counts.collected, 1);
            assert_eq!(result.counts.matching, expected.len());
            assert_eq!(result.counts.index, index);
            assert_eq!(result.entries.len(), 1);
            let row = &result.entries[0];
            assert_eq!(row.id, item["id"]);
            assert_eq!(Some(row.collected), item["collected"].as_bool());
            assert_eq!(row.reading, item["reading"]);
            assert_eq!(row.meaning, item["meaning"]);
        }
    }
    let end = page(usize::MAX, 2, None).unwrap();
    assert_eq!(end.counts.index, 1);
    assert_eq!(end.entries[0].id, "last");
    assert!(page(0, 0, None).is_err());
    assert!(page(0, 501, None).is_err());
}
