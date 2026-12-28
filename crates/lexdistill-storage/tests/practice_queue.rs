use lexdistill_core::fsrs::Rating;
use lexdistill_storage::desktop::{
    self,
    cards::{self, Language},
    catalog::Catalog,
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::process::Command;

const OWNER: &str = "student_web_01";

#[test]
#[ignore = "compares practice sets and cards to a temporary Gateway store"]
fn practice_queue() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("store.db");
    let manifest = tmp.path().join("catalog.json");
    let output = tmp.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/practice_queue_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let c = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let lang: Language = serde_json::from_value(expected["language"].clone()).unwrap();
    let id = expected["id"].as_str().unwrap();
    let ids: Vec<String> = serde_json::from_value(expected["ids"].clone()).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    let list = json!(c.practice_collections(&path, OWNER, lang).unwrap());
    assert_eq!(
        list,
        json!({"userId":OWNER,"language":lang,"collections":expected["collections"]})
    );
    let items = json!(c.practice_items(&path, OWNER, lang, id).unwrap());
    assert_eq!(
        items,
        json!({"userId":OWNER,"language":lang,"collectionId":id,"items":expected["items"]})
    );
    assert!(c.practice_items(&path, "other", lang, id).is_err());
    assert!(c.practice_items(&path, OWNER, lang, "missing").is_err());
    assert_eq!(version(), before);
    for (code, language) in [
        ("en", Language::En),
        ("ja", Language::Ja),
        ("ko", Language::Ko),
    ] {
        if code != expected["language"] {
            assert!(c.practice_items(&path, OWNER, language, id).is_err());
        }
        for i in 0..22 {
            db.execute(
                "INSERT INTO practice_collections(id,user_id,language,title,created_at)
                VALUES(?1,?2,?3,'Empty',?4)",
                params![
                    format!("{code}-{i}"),
                    OWNER,
                    code,
                    format!("2099-01-{:02}T00:00:00.000Z", i + 1)
                ],
            )
            .unwrap();
        }
        let page = json!(c.practice_collections(&path, OWNER, language).unwrap());
        assert_eq!(page["collections"].as_array().unwrap().len(), 20);
        assert_eq!(page["collections"][0]["id"], format!("{code}-21"));
        assert_eq!(
            json!(
                c.practice_items(&path, OWNER, language, &format!("{code}-0"))
                    .unwrap()
            )["items"],
            json!([])
        );
    }
    let add =
        |items: Vec<String>| c.practice_to_cards(&path, OWNER, lang, id, items, 1_800_000_000_000);
    assert!(add(vec![]).is_err());
    assert!(add((0..51).map(|n| n.to_string()).collect()).is_err());
    db.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,collected_at)
        SELECT 'bad',user_id,language,collection_id,'{}',collected_at FROM practice_items WHERE id=?1",[&ids[0]]).unwrap();
    let before = version();
    assert!(c.practice_items(&path, OWNER, lang, id).is_err());
    assert!(add(vec![ids[0].clone(), "bad".into()]).is_err());
    assert_eq!(version(), before);
    db.execute(
        "UPDATE practice_items SET user_id='other' WHERE id='bad'",
        [],
    )
    .unwrap();
    assert_eq!(
        items,
        json!(c.practice_items(&path, OWNER, lang, id).unwrap())
    );
    db.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,collected_at)
      SELECT 'elsewhere',user_id,language,language||'-0',question_json,collected_at FROM practice_items WHERE id=?1",[&ids[0]]).unwrap();
    db.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,collected_at)
      SELECT 'wrong-lang',user_id,CASE language WHEN 'en' THEN 'ja' ELSE 'en' END,collection_id,question_json,collected_at FROM practice_items WHERE id=?1",[&ids[0]]).unwrap();
    assert_eq!(
        items,
        json!(c.practice_items(&path, OWNER, lang, id).unwrap())
    );
    assert!(
        c.practice_to_cards(&path, "other", lang, id, ids.clone(), 1_800_000_000_000)
            .is_err()
    );
    let mut pick = ids.clone();
    pick.extend([
        format!(" {} ", ids[0]),
        "bad".into(),
        "elsewhere".into(),
        "wrong-lang".into(),
        "ghost".into(),
    ]);
    let receipt = json!(add(pick).unwrap());
    assert_eq!(
        receipt["skippedItemIds"],
        json!(["bad", "elsewhere", "wrong-lang", "ghost"])
    );
    assert_eq!(receipt["createdCount"], 3);
    assert_eq!(receipt["cardIds"].as_array().unwrap().len(), 3);
    let mut stmt = db
        .prepare(
            "SELECT json_object('type',type,'front',front,'back',back,'tags',tags)
        FROM flashcards WHERE user_id=?1 AND language=?2 AND id LIKE 'card_pq_%'
        AND json_extract(fsrs,'$.state')='NEW' AND json_extract(fsrs,'$.reps')=0 ORDER BY front",
        )
        .unwrap();
    let cards: Vec<Value> = stmt
        .query_map(
            params![OWNER, expected["language"].as_str().unwrap()],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
        .map(|r| serde_json::from_str(&r.unwrap()).unwrap())
        .collect();
    assert_eq!(json!(cards), expected["cards"]);
    let card_id = receipt["cardIds"][0].as_str().unwrap();
    let original = json!(cards::get(&path, OWNER, card_id).unwrap());
    desktop::commit(
        &path,
        &desktop::Review {
            user_id: OWNER.into(),
            card_id: card_id.into(),
            rating: Rating::Good,
            expected_due_at: original["fsrs"]["dueAt"].as_str().unwrap().into(),
            expected_reps: 0,
        },
        1_800_000_001_000,
    )
    .unwrap();
    db.execute(
        "UPDATE flashcards SET front='Edited' WHERE id=?1",
        [card_id],
    )
    .unwrap();
    let reviewed = json!(cards::get(&path, OWNER, card_id).unwrap());
    assert_eq!(reviewed["fsrs"]["reps"], 1);
    let before = version();
    let replay = json!(add(ids.clone()).unwrap());
    assert_eq!(replay["createdCount"], 0);
    assert_eq!(replay["skippedItemIds"], json!(ids));
    assert_eq!(version(), before);
    assert_eq!(json!(cards::get(&path, OWNER, card_id).unwrap()), reviewed);
}
