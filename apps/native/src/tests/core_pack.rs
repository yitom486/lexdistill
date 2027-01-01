use super::*;
use lexdistill_storage::desktop::wordlists::everyday::{COUNT, State};
use rusqlite::Connection;

#[test]
fn core_pack_install_is_scoped_idempotent_and_uses_real_card_links() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("test.db");
    for (lang, term, query, initial) in [
        (En, "airport", "airport", 24),
        (Ko, "공항", "공항", 24),
        (Ja, "空港", "くうこう", 124),
    ] {
        let cards = study::queue(&db, lang).unwrap().total;
        let before = words::wordlists(&db, lang).unwrap();
        assert_eq!(before.rows.len(), initial);
        assert_eq!(before.core, Some(State::Available));
        let install = || Write::CorePack(lang).commit(&db, lang).unwrap();
        install();
        install();
        let after = words::wordlists(&db, lang).unwrap();
        assert_eq!(after.rows.len(), initial + COUNT);
        assert_eq!(after.core, Some(State::Installed));
        assert!(
            after
                .rows
                .iter()
                .zip(&before.rows)
                .all(|(x, y)| x.title == y.title && x.detail == y.detail)
        );
        assert_eq!(study::queue(&db, lang).unwrap().total, cards);
        let mut item = words::lookup(&db, lang, query)
            .unwrap()
            .rows
            .into_iter()
            .find(|r| r.title == term)
            .unwrap();
        assert_eq!(item.detail, "机场");
        Write::Row(item.actions.remove(0).1)
            .commit(&db, lang)
            .unwrap();
        install();
        assert_eq!(study::queue(&db, lang).unwrap().total, cards + 1);
        assert!(
            words::wordlists(&db, lang)
                .unwrap()
                .rows
                .iter()
                .any(|r| r.title == term && r.actions.is_empty())
        );
    }
}

#[test]
fn core_pack_rolls_back_late_entry_conflict_and_preserves_existing_dictionary() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("older.db");
    profile::load(&db, Some(En)).unwrap();
    let conn = Connection::open(&db).unwrap();
    conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
       VALUES('lexdistill-everyday-v1-en:cook','en','privateword','[\"已有释义\"]','本机','test','2026-12-01T00:00:00.000Z')",[]).unwrap();
    assert!(Write::CorePack(En).commit(&db, Ja).is_err());
    assert!(Write::CorePack(En).commit(&db, En).is_err());
    assert!(words::lookup(&db, En, "airport").unwrap().rows.is_empty());
    assert_eq!(
        words::lookup(&db, En, "privateword").unwrap().rows[0].detail,
        "已有释义"
    );
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM dictionary_sources WHERE id LIKE 'lexdistill-everyday-%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}
